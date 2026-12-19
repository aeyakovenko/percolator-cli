# Proof-ledger review: ea503af → ef1d4c6 (lean-svm 5b2e20c → 955345a)

One upstream commit: **ef1d4c6** "Pin lean-svm to 955345a (QueryClose, QueryMultiUpdate, CPI ledger/validate/update
combinators)". The commit message has no body.

- **Files:** `lakefile.toml` and `lake-manifest.json` (the pin), plus `README.md`, `ARCHITECTURE.md`, `AUDIT_CORE.md`,
  `INVARIANTS.md` and `PROOFS.md`, where the only change is the SHA string and the blob links (57 lines each way).
- **Unchanged:** `Percolator/`, `svm-runner/` and `scripts/` are byte-identical to ea503af
  (`git diff --quiet ea503af ef1d4c6 -- Percolator svm-runner scripts`).
- **lean-svm 5b2e20c..955345a:** six commits (46d2001, 09d144c, 7d6036e, 122d89f, 3070309, 955345a). There are 12 files,
  +1,954 / −11, and **all of them are under `LeanSVM/Verify*`**: 11 files in `LeanSVM/Verify/` plus the umbrella
  `LeanSVM/Verify.lean`. No Compiler, Runtime, CPI or World file changed.

```
LEDGER ea503af:  20 same, 0 changed, 0 missing-unreviewed, 197 replaced-ok, 543 replaced-WEAKER   (REVIEW-ea503af)
LEDGER ef1d4c6:  20 same, 0 changed, 0 missing-unreviewed, 197 replaced-ok, 543 replaced-WEAKER   (no row moved)
```

Date: 2026-12-19. This review is read-only:
- `git show` / `git diff` / `git grep` / `git archive` in `/home/ubuntu/build-tree/read-bec5e1c` and
  `/home/ubuntu/build-tree/read-lean-svm` (both fetched);
- `gh issue view 232 / 235 / 226 / 231 / 228 --comments`;
- the ledger checker.

Nothing was built. No Lean was compiled.

Abbreviations:
- `QC` = `LeanSVM/Verify/QueryClose.lean`.
- `QM` = `LeanSVM/Verify/QueryMultiUpdate.lean`.
- `QCU` = `LeanSVM/Verify/QueryCpiUpdate.lean`.
- `HCL` = `LeanSVM/Verify/HandlerCpiLedger.lean`.
- `HCV` = `LeanSVM/Verify/HandlerCpiValidate.lean`.

## Result

**The commit only bumps the pin. Nothing in percolator-lean uses the new SDK pieces.**

- **No migration.** No handler, promise or theorem moved onto the new combinators, and no LOC was removed. Verify stays at
  **43,286 (+0)**.
- **Not even compiled here.** No percolator-lean module imports the five new lean-svm modules (`QueryClose`,
  `QueryMultiUpdate`, `QueryCpiUpdate`, `HandlerCpiLedger`, `HandlerCpiValidate`), directly or transitively. Only the
  umbrella `LeanSVM.Verify` and the new modules themselves import them, and percolator-lean never imports the umbrella.
  So percolator-lean's own build does not compile them.
- **Where this sits in upstream's plan.** It is only the "Pin lean-svm" clause of upstream's own plan step P4 Half 1
  (#232 ZTS comment). The other two clauses of that step are not started:
  - migrate Insurance Withdraw (Op 2) onto `Query.CpiUpdate2`;
  - migrate CloseReceipt (Op 3) onto `Query.Close`.
- **The new lean-svm combinators are sound:** the added lines contain no `sorry` / `axiom` / `admit` / `native_decide` /
  `implemented_by` / `extern` / `unsafe` / `opaque`.
- **Caveats** (§5):
  - The CPI half of `CpiUpdate2` is entirely a premise.
  - `Contract.splTransfer` is a second SPL model that is not linked to the runtime's `splTokenTransferV1`.
  - The "zero `CoreRely`" witness models Core as a pass-through.
- **#235:** the memory model is unchanged. The new lemmas are about `AccountRegion` and the `Query.bounded`
  obligation, not about execution.
- **ELF and ABI:** no pin changed and no compiler changed, so the ELFs are inferred unchanged.
- **Ledger:** 0 rows moved.

## 1. What lean-svm 955345a adds (Q1)

### 1a. The combinators and their premises

All three `Query` kits share one shape:
- `read : Query`, a bounded guard and read phase;
- `compute : Scalar`, checked arithmetic;
- word-store field lists;
- a `run` (SolanaM code), an `eval` (the pure model), and a `model : Contract` built from `eval`.

Each also has a generic `verify` / `verifySlots` theorem that concludes `Verified` / `Validates` of `model` for **any
routed handler** `prog`. These are proved once in the SDK, which is the "contract-combinator ⇒ SolanaM lemma, per
combinator" that #232 ask 1 names.

| Kit | Effect | Generic theorem | Premises |
|---|---|---|---|
| `Query.Close` (`QC`) | Clear words on `target`, move all of `target`'s lamports to `dest`, emit an event | `Close.verify` / `verifySlots`, plus `enabled`, `reaped` (commit reaps the target to `none`), `ledger` | `u.Safe`, `u.Bounded`, `LocalTxSetup` (or `∀ j, nonDup`), `time`, `route` |
| `Query.Update2` (`QM`) | Word stores into two distinct program-owned accounts, then an event | `Update2.verify` / `verifySlots`, plus `encode_words2`, `enabled`, `ledger` | `u.Safe`, `u.Bounded`, `LocalTxSetup`, `time`, `route` |
| `Query.CpiUpdate2` (`QCU`) | `Update2`'s local stores, then an arbitrary continuation `after : … → SolanaM Unit` | `verify_local` (`payout = 0`), `verify_cpi` (`payout > 0`), `run_error` (exact error code), `ledger_local` / `ledger_cpi` / `protects_cpi` | `verify_local` adds `after_mem`; `verify_cpi` adds `after_req`, `after_ok` (§5a) |

Premise classes:
- **`Safe`** is a per-instance obligation on `eval`: distinct keys, writable, owned by `pid`, and `Fits`. It is
  stated on the pure model, so `svm_query_ok` can discharge it per handler.
- **`Bounded`** (`∀ x, len ≤ ix.size → read.bounded x`) is the SIMD-0460 read-bound obligation, the #235 route.
- **`time`** and **`route`** are the clock certificate and the routing equation. They have the same shape as the
  existing `Query.Update`.
- **`LocalTxSetup` / `nonDup`** means distinct keys. **Transactions with aliased keys are still not covered**, which is
  #232 "Next" item 2.

The CPI and ledger combinators:
- **`HCL`:**
  - `SplNativeSafe`, an inductive certificate over contract trees with `.seq` and `.invoke`;
  - `Outcome.native_of_splSafe` / `ledger_of_splSafe` (`LedgerFunds` preserved);
  - `Outcome.protects_tree` / `keep_credit_tree` (a program absent from the call tree, `Foreign`, keeps its accounts and
    credits).
- **`HCV`:**
  - `Contract.splTransfer` / `splNativeTransfer`, functional SPL transfer contracts;
  - `Encodes.of_cpi_writeback`, which composes a pre-CPI `Encodes` with slot-wise writeback;
  - `Validates.of_seq_invoke` / `seq_invoke_of_runs`;
  - `Validates.ledger_of_seq_invoke` / `protects_of_seq_invoke`;
  - `TwoLevelCpiWitness.ledger_and_protects` and `concrete_enabled_witness`.
- **Small additions:**
  - `AccountRegion.load_oob` / `initial_load_oob` / `store_readOnly` / `initial_store_foreign`;
  - `Query.sub` / `min` / `ixLen` / `argAt`, with `Decodes` gaining the `ixLen` and `argAt` fields;
  - `Query.Fits.past_end` and the `byte` / `tag` / `word` / `field` `_past_end` lemmas;
  - `HandlerGuard.run_stores_then`, and `HandlerStore` `encode_close` / `words` / `writeWords`.

**Instances:** `Close`, `Update2` and `CpiUpdate2` have **zero instantiations in either repo**. Outside the new
files, `git grep` finds `CpiUpdate2|Update2|Query.Close|SplNativeSafe|of_seq_invoke|ledger_of_splSafe|protects_tree`
nowhere: not in percolator-lean ef1d4c6, and nowhere else in lean-svm. So `Safe`, `Bounded`, `route`, `time` and
`after_*` are never shown jointly satisfiable for a real handler. The only witness is contract-level (§5c).

### 1b. Mapping to the issue checklists

| Issue item (by name) | Status at ef1d4c6 |
|---|---|
| #232 ask 1: "Prove `Validates` generically … contract-combinator ⇒ SolanaM lemma per combinator" | **SDK enabler only.** Two shapes are new in the SDK: close (`Close.verify`) and two-account update (`Update2.verify`). For the local half of local + CPI (`CpiUpdate2.verify_*`), the CPI half is a premise. No percolator handler uses them. The per-handler `validate_*` proofs are unchanged. |
| #232 ask 2: "retire or derive legacy statements; generalize the fixed canonical account list" | Not done. Nothing is retired, and all three kits still assume `LocalTxSetup` / `nonDup` (no aliased keys). |
| #232 ask 3: "Instantiate `HandlerCertified` for Core and InsuranceModule" | Not touched. |
| #232 ask 4: "Bridge `HandlerContract` to `OpContract` and the trace/`Inv` layer" | **SDK enabler only.** `ledger_of_seq_invoke` / `protects_of_seq_invoke` give `LedgerFunds` / `Protects` for a validated local + CPI step without `CoreRely`, but only once Core's real effect is supplied as `body` (§5c). Nothing consumes them, and no `LedgerTrace` constructor uses them. |
| #232 "Next" 1: "Generalize the generator beyond this shape: RequestWithdraw, Deposit/Withdraw (CPI), then the Core ops" | Shapes exist for Close and CPI. No handler was moved. |
| #232 "Next" 2: "Cover aliased-key transactions" | Not done. |
| #232 "Next" 3: "Retire the remaining per-handler `validate_*` proofs" | Not done. |
| #232 "concrete end state" item 2: "One generic I/O layer … CPI marshalling for `invoke` effects" | **Partly, at contract level.** `Encodes.of_cpi_writeback` composes the writeback. CPI marshalling is not proved generically: it sits inside the user's `after` and is assumed through `after_ok`. |
| #226 item 1, "`OwnedRecord` abbrev" | Not done. Each kit's `Safe` bundles owner, writable and `Fits` for its own shape only. This is no shared `OwnedRecord` predicate, and Verify is unchanged. |
| #226 items 2-8 | Unaffected. Items 2/5/6/7/8 were already done or noted (see the #226 comments); items 3/4 are still partial. |
| #231 item 9, "funding bundle" | Not done. The new lemmas take a single `LedgerFunds`, but no percolator lemma was changed. |
| #231 item 10, "shared SPL credit plus one generic signed-CPI forward lemma" | **Candidate only.** `CpiUpdate2.verify_cpi` plus `splTransfer` would be the shared shape, but the signed-CPI forward part (marshalling, PDA signing, callee success) is still the `after_ok` premise. `PromiseInsBufWithdrawFwd` and `PromiseVaultPayFwd` are unchanged. |
| #231 "duplicate request→wait→settle scaffold" | Not touched. |
| #231 "three copies of nested-Core-success" | Not touched. Nothing models Core as a `Contract`. |
| #231 "Auditability" (`DispatchStatements` in CI, unfolded) | Not touched. |
| #228 (10 insurance/buffer exit rows) | Not touched, and no row is restored. The new CPI kit's `after_ok` is again a premise at a mid-run state (`midState`, §5a), which is the pattern #228 objects to. Gaps 1-6 from the e0db2ac comment are all still open. |

## 2. #235: reads past `data_len` (Q2)

**The memory model is unchanged.**
- `rawLoadU64` (`LeanSVM/Runtime.lean:1872`) is still `.ok (s.readU64 ptr) s`. The #235 thread's `:4014` is an older
  line number.
- `slotByte` (`LeanSVM/Verify/World.lean:324`) is unchanged.
- Neither file is in the 12-file diffstat.

**What 46d2001 / 955345a add for #235:**
- **`AccountRegion.load_oob` / `initial_load_oob`:**
  - They state that a load past `data.size` (even inside the 10 KiB reserve) has `AccountRegion.load = false`.
  - `AccountRegion` is still **not connected to execution**, which is item 1 of the #235 accb07b comment.
- **`Query.Fits.past_end` and `byte_/tag_/word_/field_past_end`:**
  - A query read past the end makes `bounded` false, so a handler with such a read cannot discharge `Bounded`.
  - This is the "move every handler onto the bounded `Query` path" option of the #235 ask.
  - It only bites for handlers that are on that path.
- **`CpiUpdate2.Bounded`:**
  - Its docstring says it "Enforces SIMD-0460 read bounds on every branch, including zero-payout and rejection".
  - That is true for `u.read` only. `after` is arbitrary SolanaM (§5a).

**Status of the #235 done-check ("an unguarded Withdraw fails to verify"): still unmet.**
- Insurance Withdraw (Op 2) is not migrated.
- Vault Op 9 / ops 3/4, Reward SubmitBid and Core CloseAccount are unchanged.
- Round 16's deployed `6602dad3…` still runs the hoisted reads. That comes from the external #235 comment and is not
  re-checked here.

## 3. Program / ELF (Q3)

**ELF unchanged (inferred, not rebuilt).**
- **Pins and compiler:**
  - The 12 pins are untouched: no `TypedCertified*` or pin-file change.
  - The Core pin stays 113,584 B / `4011e5fd7354edacd207db3066d69fb5d5b793fbf87883bdebed25e9b15306a4`.
  - No lean-svm Compiler or Runtime file changed.
- **Compiled sources:**
  - Two compiled sources import changed SDK modules: `InsuranceModule.lean:44` (`LeanSVM.Verify.QueryUpdate`) and
    `Core/SimpleOps.lean:5` (`QueryByte`).
  - The existing `Query` defs they use are unchanged. The SDK changes are additions only: `sub` / `min` / `ixLen` /
    `argAt` (`@[inline]`, unused here), two new `Decodes` fields, and larger `svm_query_*` simp sets.
  - So the compiled code should be byte-identical. **ABI unchanged.**
- **Build status is upstream's claim:**
  - `Decodes` gained fields, and the `svm_query_run` / `svm_query_ok` / `svm_query_bounds` simp sets grew. These are
    used by `AbstractInsuranceSpecs:949,1006`, `InsuranceContract:133-241`, `PromiseWindDown:27,32` and
    `PromiseInsBufDelayedExitFwd:237`.
  - So "it still builds" (and the unchanged "769/769 jobs" in PROOFS / INVARIANTS) is upstream's claim, which I did
    not re-run.
  - The jobs count plausibly holds, because no new module enters percolator-lean's import closure.

## 4. Ledger and LOC (Q4)

**Checker:** `LEAN_REPO=/home/ubuntu/build-tree/read-bec5e1c scripts/proof-ledger-check.sh origin/main`, with
origin/main = ef1d4c6, gives **20 same, 0 changed, 0 missing-unreviewed, 197 ok, 543 WEAKER**. This is identical to
ea503af.

**Rows moved: none, so nothing to restore.** `ledger.tsv`, `replacements.tsv` and `make_replacements.py` are
unchanged.

**LOC:**
- Verify is still 101 files and **43,286 (+0)**, 3,286 over the 40K soft cap.
- The implementation is unchanged.
- lean-svm Verify grew by +1,943 net. This is SDK proof, not a TCB change, and is outside the percolator-lean Verify
  count. The SDK's soundness is the hygiene check above.

## 5. Weakening / slop / trust (Q5)

None of the following weakens a percolator-lean statement today, because nothing uses these pieces. They are premises
that **will** carry trust once handlers migrate, and the migration should discharge them rather than inherit them.

### 5a. `CpiUpdate2`: the CPI half is a premise at a mid-run state

- **`verify_local` (`QCU:167`)** assumes `after_mem`. This means the continuation `after` (arbitrary `SolanaM Unit`)
  succeeds at `midState` and leaves memory exactly as `midState`.
- **`verify_cpi` (`QCU:186`)** assumes two premises:
  - `after_req`: runtime `.ok` ⇒ `grants` ∧ `body.Enabled`;
  - `after_ok`: `body.Enabled` ⇒ `after` returns `.ok` with `CpiWriteback … body midState t`.
- **The cost.** Together these are the whole CPI: marshalling, PDA signing, callee execution and writeback. They are
  stated on `midState`, the post-local-stores state.
  - This is the same kind of mid-run obligation as #228's former `DebitInputs`.
  - e0db2ac's `linked_withdraw_of_ledger` already discharges that obligation from pre-state facts for Insurance /
    Buffer Withdraw.
  - **If Op 2 moves onto `CpiUpdate2.verify_cpi` without a lemma producing `after_ok` / `after_req` from pre-state
    facts, that would be a regression relative to e0db2ac.**
- **`Bounded`** covers `u.read` only. Reads done inside `after` (for example re-reading the market for the CPI) are
  outside the SIMD-0460 obligation. The docstring "every branch" overclaims.
- **No bridge to the ledger lemmas.** No new lemma connects `verify_cpi`'s conclusion (on
  `prog {bs.sPre with stackSp := sp}`) to the `Validates` premise of `ledger_cpi` / `protects_cpi` (on
  `prog ACC_MEM_LO (serializeTx …)`). Presumably the existing `Query.Update` route (`LocalTxSetup`,
  `HandlerStore.stack_input`) does it, but no instance shows it.

### 5b. `Contract.splTransfer` is a second, unlinked SPL model

`HCV:107` `splTransfer` requires only `src ≠ dst`, `amount ≤ srcAmount` and no overflow on `dst`, and stores
offset 64 on both accounts. Nothing links it to the runtime SPL processor `splTokenTransferV1` (`LeanSVM/CPI.lean:758`).
`git grep` finds no lemma relating them.

The two differ:

| Case | `splTokenTransferV1` (runtime) | `splTransfer` (contract) |
|---|---|---|
| Owner, size, state, frozen, mint and authority / delegate checks | Rejects when any fails | No such checks: enabled |
| `src = dst` | `.ok` (no-op) | `require false` |
| Delegate path | Also writes `delegatedAmount` / `delegateOption` | Not modeled, so `CpiWriteback = body.apply` fails |

**Consequence.** `after_req` (runtime ok ⇒ `body.Enabled`) is false for self-transfers. `after_ok` (`body.Enabled` ⇒
runtime ok with writeback equal to `body.apply`) is false whenever any of those checks fails or the delegate path runs.
A handler that instantiates `body := splTransfer …` therefore needs extra premises (authority = owner, initialized and
not frozen, same mint, `src ≠ dst`) and a lemma relating `splTransfer` to `splTokenTransferV1` under them.

This is fine as an abstraction, but it is new trust unless that refinement lemma is added. The Token-2022 path
(`Token2022Transfer`) has the same question.

### 5c. `TwoLevelCpiWitness`: "zero `CoreRely`" is contract-level only, with Core as a pass-through

- **The contract.** `contract` (`HCV:380`) is `localPair ; invoke coreScope (invoke splScope (splTransfer …))`.
  Core does no writes of its own: no ledger debit and no `require`s.
- **`ledger_and_protects` (`HCV:385`)** takes `Validates` of that contract as a premise.
- **`concrete_enabled_witness` (`HCV:517`)** builds `next` from `act.commit`. It does not build it from any SvmState
  execution.
- **So "zero `CoreRely`"** means "no `CoreRely` premise *given* a `Validates` proof of a contract in which Core is the
  identity". It does not show that Core's real Op 9 / Op 25 effects fit the `invoke coreScope body` slot.
- **For Percolator to benefit,** Core must be written as a `Contract`, and its dispatch must be proved to realise it
  (`CpiWriteback`). That is the #231 "nested-Core-success" item and the #228 bridge, restated.

### 5d. Docs

- The five docs change only the pin SHA and the links.
- PROOFS §4.7 still says "No statement that was in this stack changed in the move from that pin to the current one".
  That is true at ef1d4c6.
- No doc claims the new combinators are used. Nothing is overstated.

### Distinct new findings

**None to file as a new issue.**
- §5a-5c are proof-structure caveats on SDK pieces that nothing uses yet. They have no current user-flow money gap
  (memory: user-action gaps only), and lean-svm issues are hands-off.
- They belong in the #232 / #235 comment text below, so they are on record before P4 Half 1's Op 2 migration lands.

## 6. Suggested comments (for the user to post, if they choose)

### #232

> ef1d4c6 pins lean-svm 955345a. These SDK kits add generic `Validates` per combinator for three shapes:
> - `Query.Close` (`QueryClose.lean`): close + lamport drain + reap;
> - `Query.Update2` (`QueryMultiUpdate.lean`): two-account update;
> - `Query.CpiUpdate2` (`QueryCpiUpdate.lean`): local stores + CPI continuation.
>
> They also add the CPI-tree `LedgerFunds` / `Protects` lifts (`HandlerCpiLedger`, `HandlerCpiValidate`). This is
> ask 1 progress **in the SDK only**:
> - percolator-lean does not import the new modules;
> - no handler is migrated, and no `validate_*` proof is retired;
> - Verify is unchanged at 43,286, and the ledger is unchanged (543 WEAKER).
>
> Before Op 2 / Op 3 move over (P4 Half 1), note:
> 1. **The CPI half is still a premise.** `CpiUpdate2.verify_cpi` assumes `after_req` / `after_ok` on `midState`. That
>    is the whole CPI: marshalling, signing, callee success and writeback.
>    - e0db2ac's `linked_withdraw_of_ledger` already derives these from pre-state facts for Insurance/Buffer Withdraw.
>    - A migration that leaves `after_ok` as a premise would be weaker than today.
>    - Please add a lemma that produces `after_ok` / `after_req` from `Ready ∧ LedgerFunds ∧ CallKeys ∧ CoreLedger`.
> 2. **`Contract.splTransfer` is not linked to `splTokenTransferV1`** (`CPI.lean:758`).
>    - It has no owner, state, frozen, mint or authority checks, it rejects `src = dst` where the runtime returns `.ok`,
>      and it does not model the delegate path's `delegatedAmount` write.
>    - So `after_req` / `after_ok` cannot be discharged against the real SPL callee without extra premises.
>    - Please add a refinement lemma under explicit premises (authority = owner, initialized and not frozen, same mint,
>      `src ≠ dst`).
> 3. **`TwoLevelCpiWitness` "zero `CoreRely`" models Core as a pass-through** (`invoke coreScope (invoke splScope …)`
>    with no Core writes), and builds `next` from `act.commit`. The real gain needs Core Op 9 / Op 25 expressed as a
>    `Contract` that dispatch provably realises. That is the #231 "three copies of nested-Core-success" item.
> 4. **No aliased-key coverage yet.** All kits still assume `LocalTxSetup` / `nonDup` ("Next" 2).
> 5. **`CpiUpdate2.Bounded` covers `u.read` only.** Reads inside `after` are outside it, so the docstring's
>    "every branch" overclaims.
>
> (Review: percolator-cli proof-ledger/REVIEW-ef1d4c6.md.)

### #235

> ef1d4c6 / lean-svm 955345a:
> - **The memory model is unchanged.** `rawLoadU64` (`Runtime.lean:1872`) and `slotByte` (`Verify/World.lean:324`)
>   still return a value past `data_len`.
> - **New lemmas:** `AccountRegion.initial_load_oob` (still not connected to execution) and `Query.*_past_end` (a
>   read past the end makes `bounded` false, so such a handler cannot discharge `Bounded`). These are the
>   bounded-path option of the ask.
> - **Done-check still unmet.** Withdraw (Op 2) is not migrated onto `Query.CpiUpdate2`, so an unguarded Withdraw
>   still verifies. Vault Op 9 / 3 / 4, Reward SubmitBid and Core CloseAccount are unchanged.
> - **One caveat for the migration.** `CpiUpdate2.Bounded` constrains only `u.read`. Market reads must sit in `read`,
>   not in the `after` continuation, or they escape the bound.

### #231 (optional, short)

> ef1d4c6 (pin only): no box moves.
> - `CpiUpdate2.verify_cpi` + `Contract.splTransfer` could become item 10's "one generic signed-CPI forward lemma".
>   Today, though, the signed-CPI forward part is its `after_ok` premise, and `PromiseInsBufWithdrawFwd` /
>   `PromiseVaultPayFwd` are unchanged.

### #228 / #226

No comment suggested:
- **#228:** untouched. The only relevant point is #232 item 1 above.
- **#226:** closed, and nothing moved.

## 7. Verdict

1. **Q1. The new lean-svm pieces are generic SDK combinators, and percolator-lean only pins them.**
   - Added: `Close`, `Update2` and `CpiUpdate2` `verify`, plus the CPI-tree ledger and protect lifts.
   - They are sound (no `sorry` / axioms) and implement the SDK side of #232 ask 1 (and partly ask 4).
   - **Not used:** they are not imported or instantiated in percolator-lean, 0 handlers are migrated and 0 LOC is
     removed.
2. **Q2. #235: the memory model is unchanged.** There are new obligation-level lemmas only, and the done-check is still
   unmet.
3. **Q3. ELF: no pin and no compiler changed,** so the ELFs are inferred unchanged and the ABI is unchanged. The build
   at the new pin is upstream's claim.
4. **Q4. Ledger unchanged:** 197 ok / 543 WEAKER, 0 moved. Verify +0 LOC (43,286).
5. **Q5. No weakening today, and no new issue.** Three caveats go into the #232 / #235 comments:
   - the `CpiUpdate2` CPI premise at `midState`;
   - `splTransfer` not linked to the runtime SPL;
   - the Core pass-through in the "zero `CoreRely`" witness.

## Files

- `proof-ledger/REVIEW-ef1d4c6.md` (this file). No ledger data file changed.
