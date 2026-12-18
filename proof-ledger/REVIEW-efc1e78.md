# Proof-ledger review: 329a9a1 → efc1e78 (lean-svm bf70fd8 → 53bd4be)

Two upstream commits on origin/main:

- **65e5493** "Derive native backing from all seven classic SPL Core vault transfers" (parent 329a9a1). It carries every Lean,
  doc and pin change.
- **efc1e78** "Print the 28 checked dispatch theorem types from Lean for review" (parent 65e5493). It adds only
  `scripts/DispatchStatements.lean` (+17) and a PROOFS table (+10).

```
LEDGER 329a9a1: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER
LEDGER 65e5493: 21 same, 0 changed, 1 missing-unreviewed, 192 replaced-ok, 546 replaced-WEAKER
LEDGER efc1e78: 21 same, 0 changed, 1 missing-unreviewed, 192 replaced-ok, 546 replaced-WEAKER   (before this review)
LEDGER efc1e78: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (after re-pin)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`. Nothing was built or run, so the claim that `DispatchStatements.lean` prints is
read from the source, not observed. Line numbers are at efc1e78 unless stated. `IBW` =
`Percolator/Verify/PromiseInsBufWithdrawFwd.lean`, `VPF` = `PromiseVaultPayFwd.lean`, `PCB` = `PromiseCoreCompiledBridge.lean`.

**Result.**

- **The missing-unreviewed row is STRONGER.** The row is `TypedVaultSpecs.handleDepositCollateral_complete`, whose
  replacement is `AbstractVaultSpecs.handleDepositCollateral_complete`.
  - Its statement text and section context are unchanged, and `AbstractVaultSpecsCollateral.lean` has no hunk.
  - The only reachable definition that changed is `SplPostGen` (`AbstractToken2022VaultCpiTypes.lean:144`). It
    gained a proved conclusion field, `accounting` (:169-170), so the theorem now concludes more. The row is
    re-pinned.
- **#229 (NativeAccounting) has partial progress.** A new admissible trace rule, `LedgerTrace.classic` (PCB:167),
  derives per-step `NativeAccounting` for the seven classic SPL Core vault opcodes, so those steps no longer assume it.
  - It has no caller.
  - The `LedgerTrace.core` constructor (PCB:135-142) keeps `accounting` as a premise for every other Core step,
    including Op 12's liquidation-fee SPL transfer and the Token-2022 vault paths.
  - The external SPL step `token` premise (PCB:132-133) is unchanged.
- **#230 (vault premises) has partial progress.** The three destination survival antecedents are deleted from the
  vault `Settlement` and now appear in its conclusion. `Admitted` (nested Core success) and `CalleeFunds` remain. The
  7 vault rows stay WEAKER, and their residual text is refreshed.
- **#228 has no progress.** `Settlement.of_inputs` (IBW:752) and `of_ledger` (:742) still have no caller.
  `linked_withdraw` (IBW:765) and `delayed_settlement` (IBW:845) keep the same statements. The IBW hunk is a proof
  refactor only: `final_header` moved to lean-svm as `CpiHeader.Live.of_slot`. The 10 insurance rows are unchanged and
  stay WEAKER.
- **#231 (auditability) has partial progress.** The script selects and counts the 28 generated theorems correctly
  (10 `Dispatches`, 10 `CursorReplayChainCommit`, 8 `RejectsFrom`). Three limits remain:
  - It prints the abbreviation heads and argument names, not their unfolded meaning.
  - No build or CI step runs it.
  - It does not cover Core.
- **The lean-svm bump is purely additive** (+89/−0). No `def` or `structure` changed, and `CheckedDispatch`,
  `CertifiedAdmissibility`, `World` and `Compiler/*` are untouched.
- **No new WEAKER statement and no forbidden construct.**
- **Verify grows to 42,019 LOC (+48)** in 98 files. That is 2,019 over the 40K goal.

## 1. The stale fingerprint (missing-unreviewed row)

`explain_tdeps(329a9a1 → 65e5493)` on `AbstractVaultSpecs.handleDepositCollateral_complete`:

```
stmt equal: True   ctx equal: True
SplPostGen: c18adeac24a4 -> 2299e8080765        (only reachable change; fp 6ef1139df235 -> 536800379a50)
```

- **The new field.** `SplPostGen` (`AbstractToken2022VaultCpiTypes.lean:144`, +3, which also adds
  `import LeanSVM.Verify.AccountFunding`) gains:
  ```
  accounting : (b.acct 0).data.size ≠ 165 → (b.acct 1).data.size ≠ 165 →
    NativeAccounting c (commitTx c metas signers post)
  ```
- **Where it lands.** `SplPostGen` occurs positively in the theorem's conclusion: `VaultResult` → `PostGen.spl : b.key 6
  = splTokenProgId → SplPostGen …` (`AbstractToken2022VaultCpi.lean:32`).
- **How it is proved.** `finalizeGen` proves it (`AbstractVaultSpecsFinalize.lean:553-579`) in three steps:
  - **Source and destination.** It uses lean-svm `SplTransferPostGen.reserves` (`AccountFunding.lean@53bd4be:151`).
    That lemma uses only the existing `effect`, `lamports`, `srcNative`, `dstNative` and `distinct` fields of
    `SplTransferPostGen`, so no new runtime assumption is introduced.
  - **Readback.** `ReserveKept.readback` (:171) lifts that result to the committed records. `tok_commit` is extended to
    return `splIsNative` and `lamports` readback (:458-459), and those two conjuncts are proved.
  - **Every other key.** The `other_slots` frame handles the remaining keys, using the dex/state size ≠ 165 to exclude
    slots 0 and 1. A key absent from `c` is ruled out by contradiction with `native.2.1`.
- **Verdict: STRONGER.** No premise was added. The conclusion gains native-reserve preservation for classic SPL
  deposits.
- **Other theorems that reach `SplPostGen` / `PostGen`.** 13 public theorems had a fingerprint move with an unchanged
  statement.
  - **Conclusion side (STRONGER):** `deposit_unified`, `marketTransfers`, `handleDepositBuffer_gen`,
    `handleDepositCollateral_complete{,_noWrap}`, `handleWithdrawCollateral_complete`, `finalizeGen`, and the three
    `*_tok22_*` theorems.
  - **Premise side:** `SplPostGen.toCollateralPostGen` (:200) takes `SplPostGen` as a premise. It is a projection.
    `SplPostGen` / `PostGen` are named only in `AbstractToken2022VaultCpi{,Types}`, `AbstractVaultSpecsFinalize` (where
    `finalizeGen` proves the new field) and consumers, so this is not a loss.
  - **Also premise side:** grep (not the indexer) finds the consumers `postGen_markets` / `postGen_foreign`
    (`PromiseCoreWaveHandlers.lean:300/:335`), `PromiseCoreMktInsLaw` private helpers (:123, :135) and the private
    `vault_credit` (`PromiseCoreWaveHandlersVault.lean:33`). Their `PostGen` premise gained a field that every producer
    proves.
  - The vault `linked_withdraw` / `delayed_settlement` are among the 13, through the `Settlement` abbrev (§2), not
    through `SplPostGen`.
  - Only `handleDepositCollateral_complete` is a ledger replacement.

## 2. (a) #228 / #229 / #230: premises removed or added

| Issue | File:line | Change | Kind |
|---|---|---|---|
| #228 | IBW:742 `of_ledger`, :752 `of_inputs`, :633 `CoreCaller.ready` | **No caller** (grep: only the internal `of_inputs → of_ledger`, `of_inputs → CoreCaller.ready` uses). `linked_withdraw` :765 / `delayed_settlement` :845 statements unchanged; `Settlement` :735 still has `CoreReady →` / `FundedSite →`. | none |
| #228 | IBW:575-602 (`paid_change`), :784, :813 | `final_header` (deleted, −17) is replaced by lean-svm `CpiHeader.Live.of_slot` (`CpiHeader.lean@53bd4be:142`, same body). The inline marshal header proof is replaced by `Live.before_call` (:130). Destination survival now comes from `linked_core_credit`'s new `Live` conjunct instead of `debit_headers`' second component. | proof only |
| #229 | `AbstractToken2022VaultCpiTypes.lean:169-170` | `SplPostGen.accounting` **added to the conclusion** (§1). | conclusion + |
| #229 | `PromiseCoreWaveHandlersVault.lean:12, :76, :103-105, :317` | Private `ClassicAccounting ms c t := slotKey ms 6 = splTokenProgId → NativeAccounting c t`. `transferStep` and `vaultOpsBoth` conclusions gain it. `vaultOpsKept` (:403) is unchanged (it projects `.1.1`). | conclusion + |
| #229 | `PromiseCoreWaveHandlersVault.lean:407` | New `vaultOps_accounting : HandlerPost w o (… slotKey ms 6 = splTokenProgId → NativeAccounting c t)` for `o.code ∈ [6,7,8,9,21,24,25]`. | new theorem |
| #229 | PCB:167-182 | New `LedgerTrace.classic`. Premises: `tr`, `initial : LedgerFunds start`, `inv : w.Inv start` (**new compared with `.core`**, PRE on the trace start), `op : TokenOp o`, `token : slotKey ms 6 = splTokenProgId`, and the same bounds/policy/guard/signed/run/seed as `.core`. It **drops** `.core`'s `accounting : NativeAccounting c (commitTx …)` (PCB:141). | premise − (for 7 opcodes) |
| #229 | PCB:126-142 | `LedgerTrace` itself is unchanged. `.core` still requires `accounting` for every other Core op, and `.external` still requires `token : ext = splTokenProgId → NativeAccounting c raw ∧ …` (:132-133). `LedgerTrace.safety` (:184) is unchanged apart from its docstring. | unchanged |
| #229 | `PromiseCoreWaveHandlersLiqFee.lean:532, :536` | `liq_fee_commit` **discards** the new `tok_commit` native/lamport readback (`-`). Op 12's fee SPL transfer gets no `NativeAccounting` derivation. | residual |
| #230 | VPF:848-852 `Settlement` | **Removed antecedents:** `post.readU64 (slot 3 + lamports) ≠ 0 →`, `accOwner post (slot 3) = (b.acct dest).owner →`, `(dataLen).toNat = (b.acct dest).data.size →`. **Added conclusion:** `CpiHeader.Live post (b.slotPtr 3) (b.acct dest).owner (b.acct dest).data.size ∧ …`. | premise − (3) |
| #230 | VPF:756-810 `paid_change` (private) | Its conclusion gains `CpiHeader.Live v (a 3) (accOwner s (a 3)) …`. `Debited.header` now returns `HdrEq` (:655), and `Debited.key` is deleted (subsumed by `HdrEq.key`). | proof |
| #230 | `PromiseLinkedCoreCpi.lean:427` `linked_core_credit` | Its conclusion gains `CpiHeader.Live t views[3] owner dataLen` (via lean-svm `CpiHeader.of_commit` :87 / `writeback` :36). Its premises are unchanged; the private `payout_credit` (:342) takes `nd hi wr`, which the caller already had. | conclusion + |
| #230 | VPF:829-840 `Paid` | **Unchanged:** `accounts`, `site.cpiHandler = runtime`, `linkedCalleeProgs`, `Registered`, `CalleeFunds` (:834), `Admitted` (nested Core success, :834), and `ExitGate`. No vault `of_inputs`/`CoreCaller` twin exists. | residual |

PROOFS.md (efc1e78:1612-1616) describes this accurately. `LedgerTrace.classic` covers the seven classic Core vault
operations, and "Other Core steps and external SPL steps still require native balance accounting."
README (`of_inputs` "discharges the nested call … from the serialized account checks") is the carried-over overstatement
from REVIEW-329a9a1 §1.
The `LedgerTrace.safety` docstring (PCB:183) now reads "Initial funding suffices under the native accounting and external
SPL survival rules in LedgerTrace". That fixes the REVIEW-33dcebd item: the old text said "the only input balance
hypothesis is on the initial ledger" while `.core` carried `accounting`.

## 3. Ledger verdicts

- **`TypedVaultSpecs.handleDepositCollateral_complete`: STRONGER** (§1). It is re-pinned to
  `AbstractVaultSpecs.handleDepositCollateral_complete@536800379a50`.
- **The 7 vault exit rows stay WEAKER.** Their residual text is refreshed in section `329a9a1..efc1e78`:
  - `certified_percolatorVault_withdraw_delayed_exists`, `vault_withdraw_delayed_flat_dispatch`,
    `vault_withdraw_delayed_dispatch_general`, `vault_withdraw_delayed_exists`, `handleWithdrawVault_delayed_exists`,
    `handleWithdrawVault_end_to_end`, `vault_withdraw_dispatch_end_to_end`.
  - The destination survival facts are now derived. The baselines were unconditional, while `Paid` still assumes
    `Admitted`/`CalleeFunds`/`Registered`/runtime on the existential site/staged state (REVIEW-1618a1f rule 1).
  - `linked_withdraw` / `delayed_settlement` (VPF:856/:928) are **STRONGER** than at 329a9a1 (antecedents removed), but
    not enough to restore the rows.
- **The 10 insurance/buffer rows stay WEAKER, with no residual change.** The statements are identical and the IBW hunk is
  proof-only.
- **No other fingerprint moved** among ledger rows. After the re-pin: 21 / 0 / 0 / 193 / 546, with 739 rows.
- **The regenerated `replacements.tsv` was diffed** against 329a9a1 (columns old_name, new_names, reviewed_fp). Only two
  things changed:
  - `handleDepositCollateral_complete`'s pin.
  - The `reviewed_fp` of the two `MISSING` WEAKER rows `TypedTokenOwnerPin.{InvocationOwnerPin,OwnerPin}.classic`,
    which went from `-` to `f3bdda4de484`.
- **That second change is a cosmetic collision, not a finding.** `make_replacements.py` resolves deleted names by
  unique short name, and the new `LedgerTrace.classic` is now the only `classic`. The checker looks those rows up with
  the baseline statement, finds them MISSING, and never reads that column. Passing the baseline statement in
  `make_replacements.py` would remove it, but it also blanks about 30 existing `reviewed_fp` values, so it was left
  alone.

## 4. (b) `scripts/DispatchStatements.lean` (#231)

Read from source; not run.

- **What it does.**
  - It imports `TypedCertifiedIndex`, which imports all 12 `TypedCertified*` leaves.
  - It iterates over every environment constant named `Percolator.Verify.<X>.<y>` that is a theorem and whose
    `type.getForallBody` head is `Dispatches`, `CursorReplayChainCommit` or `RejectsFrom`.
  - It prints `name : type` sorted by name, and `throwError`s unless the counts are exactly 10 / 10 / 8.
- **The counts match the source.** There are 10 `checked_dispatch` invocations, each generating `$eq : Dispatches …` and
  `$replay (cert) : CursorReplayChainCommit cert …`, and 8 carry `reject_from`, which generates `RejectsFrom art …`
  (lean-svm `CheckedDispatch.lean@53bd4be:405-417`).
  - The generated names live directly in the leaf namespace, so the `getPrefix.getPrefix == Percolator.Verify` filter
    selects them.
  - A hand-written theorem with the same head, or a moved one, would change a count and fail the script.
- **Limits for auditability:**
  1. **It prints the heads, not their unfolded meaning.** The output looks like
     `Dispatches EwmaOracle.dispatch rows PErr.invalidInstruction` and
     `∀ cert, CursorReplayChainCommit cert EwmaOracle.dispatch expectedElfSize expectedSha256Hex`.
     - The table (`rows`), the size and digest constants, and the obligation bodies (`CursorRuntimeInput`,
       `SourceCorrespondenceOn`, `CursorSourceObligations`, CheckedDispatch.lean:379-393) are names, not values.
     - A reviewer still reads the lean-svm abbrev bodies and the leaf `def`s.
     - Because nothing was run, it is also unverified whether default `pp` settings elide any subterms.
  2. **Nothing enforces it.** It is not a `lean_lib` target, and `scripts/build-and-test.sh` does not call it, so the
     10/10/8 count check runs only by hand.
  3. **Core and EvilMatcher are not covered.** `TypedCertifiedCore` states its dispatch facts by hand
     (`certified_core_chain_txn_commit : CursorChainCommit …` :187, `certified_core_unknown_opcode_rejects` :166). Those
     heads are not in the script's list, so the main program's statements are not printed.
  4. **`CursorReplayChainCommit` is conditional.** It assumes the certificate and its size, digest and source
     correspondence. PROOFS' new table states "The theorem does not construct the certificate", which is accurate.

## 5. (c) lean-svm bf70fd8 → 53bd4be

One commit, "Transport funded headers through caller staging and conserve native SPL reserves". It is +89/−0:

| File | + | Content |
|---|---|---|
| `AccountFunding.lean` | +53 | New `def ReserveKept` (:145; token + lamport conservation for a native account, in ℕ), `SplTransferPostGen.reserves` (:151), `ReserveKept.readback` (:171), `NativeAccounting.of_transfers` (:184), and `#print axioms` for each. New import `SplTransferAuto`. |
| `CpiHeader.lean` | +36 | New `Live.before_call` (:130) and `Live.of_slot` (:142; the old IBW `final_header`, generalized to `Fin n`). |

- **Untouched:** `CheckedDispatch`, `CertifiedAdmissibility`, `World` (`commitTx`) and every `Compiler/*` file.
- **No existing `def`, `structure` or theorem changed** (zero deleted lines). `NativeAccounting`, `SplTransferPostGen`
  and `LedgerFunds` are unchanged.
- **Forbidden constructs:** none were added in either repo (diff grep for
  `axiom`/`sorry`/`admit`/`native_decide`/`partial`/`unsafe`).

## 6. (d) Public statement diff 329a9a1 → efc1e78 (indexer, all public decls)

- **Removed:** none.
- **Added:** `PromiseCoreCompiledBridge.LedgerTrace.classic` and `PromiseCoreWaveHandlersVault.vaultOps_accounting`.
- **Statement text changed:**
  - `AbstractVaultSpecs.tok_commit`: the conclusion gains `splIsNative` and `lamports` readback.
  - `PromiseLinkedCoreCpi.linked_core_credit`: the conclusion gains `Live`.
  - Both are STRONGER, with no premise change.
- **Fingerprint moved with unchanged text:** the 13 theorems in §1, which include the vault `linked_withdraw` /
  `delayed_settlement` (through the `Settlement` abbrev, §2). All are STRONGER or premise-side projections.
- **No new WEAKER and no slop.** The LOC change is +48 net. Proofs were moved to lean-svm and the new derivations are
  short.

## 7. LOC

- **Verify: 41,971 → 42,019 (+48)**, measured with `git grep -c ""` over `Percolator/Verify/*.lean`, in 98 files.
  INVARIANTS:17, PROOFS:33 and README:16 all state 42,019.
- The stack is **2,019 over the 40K goal**. Since f216be7 the total is +600.
- This commit's growth is small and real: a derivation replaces an assumption. The two uncalled forward lemmas from
  329a9a1 (`of_inputs`, `CoreCaller.ready`) remain unwired.

## 8. Open items

1. **#228:** wire `of_inputs`/`of_ledger` into `linked_withdraw`/`delayed_settlement` (unchanged from REVIEW-329a9a1 §6.1-6.3).
2. **#229:**
   - Make `LedgerTrace.classic` the way traces are built, or derive `accounting` inside `.core` from a frame lemma for
     the remaining opcodes:
     - non-token Core ops (Core-owned data only);
     - Op 12 fee transfer (`liq_fee_commit` already reads the fields back and drops them);
     - Op 19 close;
     - Token-2022 vault ops.
   - The external SPL `token` premise remains.
3. **#230:** derive the vault `Admitted` (nested Core success, a CDF twin for Core opcode 7) and `CalleeFunds`. Survival
   is now done.
4. **#231:**
   - Run `DispatchStatements.lean` from `build-and-test.sh` so the 10/10/8 check is enforced.
   - Optionally print with the abbrevs unfolded (or `#print` the three abbrevs and each `rows`, size and digest).
   - Add Core's hand-written dispatch/commit/reject theorems to the printed set.

## Files

- `proof-ledger/REVIEW-efc1e78.md` (this file).
- `proof-ledger/make_replacements.py`: new section `329a9a1..efc1e78`, covering the `handleDepositCollateral_complete`
  re-pin (STRONGER) and the residual refresh of the 7 vault WEAKER rows.
- `proof-ledger/replacements.tsv`: regenerated, with pins at efc1e78.
