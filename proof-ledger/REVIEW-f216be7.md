# Proof-ledger review: cee92d2 → 8194adf → f216be7 (lean-svm cc4cd05 → 52e4483 → ce3aca1)

This file covers two upstream commits. §1–§5 review 8194adf. §6 reviews f216be7, which has origin/main as its parent
8194adf. **At f216be7 the checker reads `21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546
replaced-WEAKER`, and the replacements are pinned at f216be7.**

Date: 2026-12-18. This review is read-only. It used `git show` / `git diff` / `git grep` in
`/home/ubuntu/build-tree/read-bec5e1c` (8194adf; origin/main later moved to f216be7, §6) and `/home/ubuntu/build-tree/lean-svm`. Nothing was
built. Commit and doc text was treated as untrusted; every claim below was checked against the source.

Commit: 8194adf "Share queue, market and certified dispatch proofs and trace a vault payout from its request".

```
before (replacements pinned at cee92d2): 21 same, 0 changed, 5 missing-unreviewed, 188 replaced-ok, 546 replaced-WEAKER
after  (pinned at 8194adf):              21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER
```

**Result.**

- **The 5 missing rows are all non-weaker.** 4 are EQUIVALENT and 1 stays STRONGER. No row was added to WEAKER, and
  none was restored.
- **The vault request→payout trace removes none of the listed vault premises.** It derives only the four
  request-dependent `Ready` fields (§3). The 7 vault exit WEAKER rows stay WEAKER; their residual text is refreshed.
- **#226 (issue numbering):**
  - Item 2 (certified wrappers) is done as a lean-svm macro.
  - Item 6 (`queue_refines`) is done.
  - Item 7 (Token-2022 relocation) is done.
  - Items 1, 3, 4 and 5 are partial.
  - Item 10 (shared SPL credit / signed-CPI forward) is **not** done; only `seq_ok` moved.
- **Verify LOC is 41,426** (−510 from 41,936). Of that, −506 is the Token-2022 relocation into lean-svm (+543
  there), so the rest of Verify nets about −4. `PromiseVaultPayFwd` grew by +71.
- **No program-source or ELF-pin change.** No `expectedElfSize` / `expectedSha256Hex` value changed, and nothing
  outside `Percolator/Verify` moved.
- **Forbidden constructs:** no added line in Percolator, or in lean-svm `cc4cd05..52e4483`, contains `sorry`,
  `axiom`, `admit`, `native_decide`, `implemented_by` or `unsafe`.

## Scope

- **Verify diff:** 20 files, +252/−762.
  - `AbstractToken2022VaultCpi` −506: moved to lean-svm `Token2022Transfer`.
  - `PromiseVaultPayFwd` +71: `Entry` split, `Settlement`, `ticket_ready`, `delayed_settlement`.
  - 10 `TypedCertified*` files −57 net: the `checked_dispatch` command.
  - `Promise6ProgCompiledRefinement` −2: `queue_refines` / `QueueResult`.
  - `PromiseCoreMktInsLaw` −3: `market_post` / `MarketLaw`.
  - `PromiseInsBufWithdrawFwd` −10: `Entry extends ExitInput`.
  - Four files drop local copies of `bind_ok` / `seq_ok`.
- **lean-svm cc4cd05 → 52e4483:** two commits (088aa39, 52e4483), four files, +619/−0. **Additive only.**
  - `CheckedDispatch.lean` +21 at :403. It adds the scoped `checked_dispatch` syntax/macro and `seq_ok`. Every
    existing definition is unchanged, including `runEntry_ok_iff` (:47), `handler_ok_of_entry` (:59),
    `dispatchRows_eq` (:88), `Dispatches.rejectsFrom` (:237) and `fullCursorReplay_chain_commit`.
  - `ExitInput.lean` +53 (new): `OwnedRecord`, `ExitInput`, `OwnedRecord.check` and `ExitInput.check`.
  - `Token2022Transfer.lean` +543 (new).
  - `Verify.lean`: +2 imports.
  - **Not touched:** `CertifiedAdmissibility.lean`, `World.lean` (`commitTx`), the Compiler and `ExitViewAuto`. No
    admissibility, commit or ELF semantics changed.
- **Token-2022 relocation check.** `MirrorTransferPrep`, `ForeignFunds`, `unsigned_prep_sA` / `signed_prep_sA`,
  `SlotPtrFacts` and the `MirrorTransferPrep.*` lemmas were compared with the deleted Percolator text. The only
  changes are:
  - `Fin 7` → `Fin count` and `Slots` → `TxSlotBundle … count`;
  - the hard-coded program slot `6` → a `token` parameter. Percolator instantiates it with `(token := (6 : Fin 7))`.

  The field text is otherwise identical (`hInvProg : inv.progKeyPtr = keyPtr (b.slotPtr token.val)`). A generalization
  with no weakening.
- **Docs:**
  - PROOFS / INVARIANTS / README describe the vault result as conditional: "under the withdrawal, call, margin and
    account checks". They also say "after a request and a wait with no other transactions". This is accurate.
  - The PROOFS line-anchor refresh and the module LOC table (`AbstractToken2022VaultCpi*` 1,687 → 1,181) agree with
    the tree.

## 1. The 5 missing rows

| Row | Cause | Verdict | New pin |
|---|---|---|---|
| `TypedCertifiedGovernanceModule.entry_ok_iff` | The pinned `dispatch_eq_of_opcode` is now macro-generated | **EQUIVALENT** | `certified_governanceModule_lock_sound` (fp `dd5caae0159c`, unchanged) |
| `TypedCertifiedIncentivesModule.entry_ok_iff` | same | **EQUIVALENT** | `certified_incentivesModule_claimEpoch_sound` (`3a90e4ebf1bf`, unchanged) |
| `TypedCertifiedInsuranceModule.entry_ok_iff` | same | **EQUIVALENT** | `certified_insuranceModule_withdraw_sound` (`07606ef95945`, unchanged) |
| `TypedCertifiedPercolatorVault.entry_ok_iff` | same | **EQUIVALENT** | `certified_percolatorVault_withdraw_sound` (`6c9b6e5f597a`, unchanged) |
| `TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws` | `core_op_mktStepLaws` restated through an abbrev | **STRONGER** (unchanged) | `core_op_mktStepLaws` + `market_post` |

- **`entry_ok_iff` ×4.**
  - Each module now writes `checked_dispatch dispatch_eq_of_opcode for X.dispatch with rows else E cursor_replay
    certified_X_full_cursor_replay_chain_commit at expectedElfSize expectedSha256Hex reject_from N as
    certified_X_unknown_opcode_rejects` (for example `TypedCertifiedPercolatorVault.lean:18`).
  - The macro (lean-svm `CheckedDispatch.lean@52e4483:405-417`) expands `route` to
    `theorem eq : Dispatches program rows bad := @dispatchRows_eq rows bad`. That is text-identical to the deleted
    theorem.
  - `commit` expands to the deleted `fullCursorReplay_chain_commit cert _` theorem.
  - `err` expands to `theorem name (art : CheckedArtifact sz digest) : RejectsFrom art program bad n :=
    Dispatches.rejectsFrom eq (by decide) (by decide)`. The old theorem got `art` as an explicit section `variable`,
    so it is the same.
  - The reject bounds are unchanged: Governance 11, Incentives 9, Insurance 6, LimitMatcher 6, Matcher 3, Reward 5,
    Vault 10, Ewma 3. OracleAdapter and OracleAmm had none before and have none now.
  - The underlying `entry_ok_iff` content is still lean-svm `runEntry_ok_iff` (:47), which is untouched.
- **Mkt law row.**
  - `core_op_mktStepLaws` (`PromiseCoreMktInsLaw.lean:201`) is now `forOp w o (MktInsStepLaw … ∧ MktBufStepLaw …)`.
  - `forOp` is a local notation for the abbrev `MarketLaw` (:188).
  - `MarketLaw` unfolds to the cee92d2 binders in the same order, with the same conclusion: `AgaveTxBounds` →
    `w.Inv c` → `CpiPolicyAgave` → `Token2022NoOwnerEscalation` → `ExtendedSignerOk` → `StepScope o c metas` →
    handler run → `c.accts k = some a` → `(commitTx …).accts k = some a'`.
  - The proof body moved into `market_post` (:145), stated as a `HandlerPost`.
  - Its tdeps closure grew from 56 to 168, so nothing was lost through the notation.
- **Open, non-blocking.** The 28 dispatch / replay / reject theorems are now macro output and invisible to the
  text indexer. Their statements are fixed by the macro text, which is covered by the lean-svm pin. A change to the
  macro would not show up as a ledger fingerprint change.

## 2. #226 items (live issue numbering)

| # | Item | Status at 8194adf |
|---|---|---|
| 1 | `OwnedRecord` | **Partial.** It is defined in lean-svm `ExitInput.lean:13`. It is used only in vault `Entry` (`vaultHeader`, `portfolio`, `PromiseVaultPayFwd.lean:103`) and in the two `ExitInput`s. Verify `accDataLenOffset` mentions fell from 195 to 184, out of ~181 length triples. |
| 2 | Generic certified wrappers | **Done (as a macro).** `checked_dispatch` generates the dispatch equation, replay commit and unknown-opcode reject in all 10 `TypedCertified*` files: −95/+38 in Verify, +15 in lean-svm. `rows` and the `*_sound` wrappers are still per-module. |
| 3 | `HandlerPost` everywhere | **Partial.** Only `PromiseCoreMktInsLaw.market_post`. |
| 4 | Duplicated helpers | **Partial.** `bind_ok` was dropped from `PromiseVaultDelayedExitFwd` / `TypedRewardModuleSpecs`, and `seq_ok` from `TypedInsCpiForward` / `TypedVaultCpiForward`. |
| 5 | Shared `ExitInput` | **Partial.** lean-svm `ExitInput` has 4 fields: signer, `OwnedRecord` receipt, parent binding and owner binding. Only the two withdraw `Entry`s (vault, insurance) extend it. Request and cancel do not. |
| 6 | `queue_refines` | **Done.** `Promise6ProgCompiledRefinement.queue_refines` (:722) and `QueueResult` (:714) serve all four of `vault_request_refines` (:747), `vault_cancel_refines` (:772), `insurance_request_refines` (:818) and `insurance_cancel_refines` (:838). The statements are equal after unfolding `QueueResult`. Net −2 LOC; the ~70 estimate did not materialize. |
| 7 | Token-2022 mirror relocation | **Done.** −506 in Verify, +543 in lean-svm `Token2022Transfer.lean` (generalized; see Scope). |
| 8 | Reaping | Done earlier (1618a1f). |
| 9 | Funding bundle | Not started. |
| 10 | Shared SPL credit and generic signed-CPI forward | **Not done.** `paid_change`, `prepare` / `signer` / `fits` / `transfer`, `Admitted` (TVCF:200) and `Accounts` (TVCF:210) have no hunks. The only change is `seq_ok`, moved to lean-svm (~6 LOC of the 145–185 estimate). |

The task's labels match: "shared queue refinement" is item 6, "certified dispatch wrappers" is item 2, and
"shared SPL credit / signed-CPI" is item 10.

## 3. Vault request→payout trace (`PromiseVaultPayFwd.lean` unless noted)

**New theorem:** `delayed_settlement` (:937).

- **Chain:**
  1. `vault_request_withdraw_exists`: a committed request `ExitStep` on `exitMetas … false (pfl :: perc :: mkts)`.
  2. `next = advanceSlot (commitTx c req [owner] t) ticket.unlock`. The slot moves to **exactly** the unlock slot,
     and no other transaction runs in between.
  3. `recOf next receipt = ticket`.
  4. For every 11-slot bundle on `next` whose slots 0 and 1 are `vault` and `receipt` (non-duplicate):
     `quote ≤ proRata (burn, ticket.exitCap, ticket.pending)` ∧ `Settlement …` (:857).
- **What is derived:** `ticket_ready` (:917) derives the four request-dependent `Ready` fields (:135–:140) from the
  committed record:
  - `covered` (burn ≤ pending), from `qty ≤ ixReq request`;
  - `allotted` (pending ≤ shares);
  - `reserved` (burn ≤ totalPending), from `fitPend` and the request's +`ixReq`;
  - `mature`, from `le_refl`, which is why settlement is only at the exact unlock slot.

  These four fields were premises of `linked_withdraw` at cee92d2, and they also discharge the cee92d2 §4 item "no
  request→wait→settle chaining for the vault" at source level.
- **The cap.**
  - The cap conclusion is an upper bound only. `quote = pay = min live (proRata burn exitCap pending)` (:84, :824),
    read against the request-time `exitCap` / `pending` through `readSized`.
  - The exact credit is still `quote` inside `Settlement`.
  - Insurance `delayed_settlement` instead rewrites the amount to `quote st ticket` by equality
    (`PromiseInsBufWithdrawFwd.lean:736`, `rw [eq]`).
- **Request-side premises** (entry state, acceptable):
  - `LocalTxSetup`, `Signed`, `Funded`, `Bound`, `Pinned` and `PortfolioReady` (open or idle portfolio);
  - `navFit`, `tag = 5`, `pos`, `le`, `tot`, `dead`, `due` and `fitPend`;
  - **`idle : (recOf c receipt).pending = 0`**: only a receipt with no pending request is covered.

**cee92d2 vault premises:**

| Premise (REVIEW-cee92d2 §1) | Status at 8194adf |
|---|---|
| `Admitted` (nested Core success) | **Still assumed.** It is inside `Paid` (:838, unchanged), via `Settlement`; the definition is TVCF:200. |
| `ExitGate` | **Still assumed** (:830, inside `Paid`). |
| `MarketChecks` idle-only | **Still a premise** of `delayed_settlement`, on the post-wait serialized state. It is discharged only by `Ready.idleChecks` (:205) / `idle_reaches_core` (:617). There is no idle corollary of `delayed_settlement`, although the request side admits an idle portfolio. |
| `site.cpiHandler = runtime`, `pid ∈ linkedCalleeProgs` | **Still premises** inside `Paid`. Vault `AtCore` still has no `CfgEq`. |
| `Accounts`, `Registered`, `CalleeFunds` | **Still premises** inside `Paid`. |
| `limit` | **Still a premise** (`trailCount … ≤ MAX_LEGS`; `trailCount := markets`, :827). |
| Destination survival facts (3) | **Still premises**, in `Settlement` (:857). |

- **`Entry` is still assumed** on the post-wait serialized state (:103). It covers `ExitInput` (signer, receipt
  owned/size/magic, bound to vault and owner), `valid`, `lock`, `cooled`, `navFit`, `pos`, `backed`, `dead`,
  `queued`, `refund`, the stack and the layout. This matches the insurance twin, which also takes `Entry` after the
  wait.
- **Other premises still taken:** `op = 3`, `quote > 0`, classic token, `WritableSlot` and size 165.
- **`Settlement` is new only as a name** (:857). It is a `def` for the unchanged `Paid …` conclusion of
  cee92d2's `linked_withdraw`, and `linked_withdraw` (:867) now states `Settlement …`, which is definitionally the
  same.

**Restoration check (direct).** The baseline `TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch` takes only
entry-state `DelayedFlatHyps` plus `opcode = 3`, and concludes all of the following unconditionally:

- `PercolatorVault.dispatch … = .ok () v`;
- `WithdrawPostFull` (share/receipt debit, dest +payout, dexVault −payout);
- the payout **equation** `payoutOfFull = min(live, capLim)`;
- on a full burn, receipt `pending / requestSlot / unlockSlot / exitCap = 0`.

The baseline `TypedEntrypointDispatch.vault_withdraw_delayed_exists` has the same conclusion at the entrypoint
(`(0, v)`), under `WithdrawSafety`, `PayHypsTrail` and `PayContractTrail`, which are entry-state.

`delayed_settlement` is weaker than both:

- dispatch success needs `Admitted` and `ExitGate`;
- the cap is a `≤`;
- there is no commit-level receipt, capital or DEX-vault debit;
- it is not ELF-level.

**None of the 7 rows is restored.** Their residual text is refreshed (`make_replacements.py`, section
`cee92d2..8194adf`).

## 4. Slop and LOC (41,936 → 41,426; −510)

- **Real reductions:** item 7 (relocation, −506), item 2 (−57 in Verify) and the helper dedup.
- **Real additions:** `delayed_settlement` / `ticket_ready` / `Settlement` (~+75).
- **Excluding the relocation, Verify is flat** (about −4).
- **Duplication added:** a second `ticket_ready` / `delayed_settlement` / `Settlement` / `Entry` now parallels
  `PromiseInsBufWithdrawFwd` (:95, :631, :720, :736).
  - Both are request ExitStep → `advanceSlot` to unlock → `readSized` receipt → `ticket_ready` → `linked_withdraw`.
  - A generic "request, wait, settle" combinator, parametric in the record codec and the `Ready` extension, would
    remove about 30–40 LOC. This is the settlement-scaffold half of item 5, which is still missing.
- **Indirection with no saving:**
  - `forOp` / `forDispatch` are local notations over `MarketLaw` (`PromiseCoreMktInsLaw.lean:187–199`). They hide the
    nine hypotheses of six public theorems behind notation, for −3 LOC. Readers and the ledger now see
    `forOp w o (…)` instead of the premises.
  - `core_op_mktInsStepLaw` / `core_op_mktBufStepLaw` (:208–:212) have no users outside the file. Only the
    `core_dispatch_*` forms are cited, in PROOFS row 18 and `PromiseCoreMktInsLaw.lean:253`/`:289`.
- **`QueueResult` saves almost nothing** (net −2) but is a fair abstraction: one refinement rule for four theorems.
- **Item 10 is still the largest open saving:** about 145–185 LOC (REVIEW-cee92d2 §3). Nothing in 8194adf touches
  the duplicated vault/insurance signed-CPI forward or the SPL-credit proof.
- **No vacuous or overstated theorem was found.** The commit message's "trace a vault payout from its request" is
  accurate only as a conditional, source-level trace. The docs state those conditions.

## 5. Open items

- **Vault `Admitted` / `ExitGate` / `CalleeFunds` / handler and linked premises / `MarketChecks`.** These are
  unchanged from cee92d2 and are the remaining distance to restoring the 7 vault rows. No idle corollary of
  `delayed_settlement` was added.
- **Settlement is only at exactly `ticket.unlock`, with no interleaved transaction.** Settlement after a later slot,
  or after other transactions, is not covered. This applies to both vault and insurance.
- **No commit-level debits** (receipt, Core capital, DEX vault) on the vault path.
- **Ledger blind spot:** macro-generated certified theorems (§1).

## Files

- `proof-ledger/make_replacements.py`: new section `cee92d2..8194adf`. It re-pins 4 `entry_ok_iff` rows to `*_sound`
  (EQUIVALENT), keeps the Mkt-law row STRONGER on `core_op_mktStepLaws` + `market_post`, and refreshes the residual
  text of the 7 vault WEAKER rows.
- `proof-ledger/replacements.tsv`: regenerated at f216be7. Only those 12 rows changed beyond the pin sha.

## 6. f216be7 "Use shared account and receipt guards for queued requests and cancellations" (lean-svm 52e4483 → ce3aca1)

```
LEDGER f216be7: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (no fingerprint moved)
```

**Percolator diff** (Verify +41/−42):

- **`PromiseVaultDelayedExitFwd.Entry`** (:155).
  - Nine fields (`oS`, `vO`, `rO`, `vL`, `rL`, `vM`, `rM`, `rV`, `rK`) are replaced by `ticket : ExitInput …
    PvRecOff.vault PvRecOff.owner` and `header : OwnedRecord … PvOff.size MAGIC_PVAULT`.
  - `entry` (:182) builds both from `Bound`, as before.
  - `vault_request_withdraw_exists` (:755) and `vault_cancel_withdraw_exists` (:899) recover the old boolean guards
    with the new lean-svm `OwnedRecord.guards` / `ExitInput.guards`. `Entry` is internal (derived from `Bound`), so no
    public premise changed.
- **`PromiseInsBufDelayedExitFwd`.**
  - `ins_buf_request_withdraw_exists` (:360) builds an `ExitInput` ticket.
  - `ins_buf_cancel_exists` (:263) builds only an `OwnedRecord`. Cancel takes no pool account, so it has no parent
    binding; the commit message says so.
  - Neither public statement changed.
- **`PromiseVaultPayFwd.Settlement`** (:857) changes from `def` to `abbrev`. This is transparency only; the body is
  identical.
- **No program-source / ELF-pin change.** No forbidden construct was added in Percolator or in lean-svm
  `52e4483..ce3aca1`.

**lean-svm 52e4483 → ce3aca1** is one commit, +108/−0, **additive only**:

- **`ExitInput.lean` +13:** `OwnedRecord.guards` and `ExitInput.guards`. These are projections to `beq` / `decide`
  form.
- **`Compiler/HostCompatibility.lean` +94 (new).**
  - It defines `LegacyHost`, the d3694c1 host field.
  - `host_iff` (:31): given `LegacyHost`, the dirty-set `HostSafe` ⟺ `CompatibleClears`. A byte that a syscall clears
    from the dirty set is neither active-and-saved nor followed by a successful syscall.
  - `legacy_to_host` (:72) and `legacy_of_args` (:80) are sufficient conditions: no syscall clears a private byte, or
    the SDK `SyscallArgsSafe` holds.
  - **This formally characterizes the open direction noted in the b238c4d `_ELFB` reasons** ("not formally compared
    with the d3694c1 form for programs with syscalls; only `host` is open"). The new `host` obligation equals the old
    one plus exactly `CompatibleClears`.
  - **It is not instantiated for any Percolator ELF.** No Percolator file imports it, so the gap is characterized but
    not discharged per program.
  - **No verdict changes.** Those rows were already accepted as EQUIVALENT, on the basis that `obs` is discharged per
    input by `FullCursorReplayCertificate.toRuntimeAdmissibility`.
- **Untouched:** `CertifiedAdmissibility`, `World` (`commitTx`), `CheckedDispatch` and the existing Compiler files.

**#226 after f216be7.**

- The commit says "Closes #226".
- **Item 5 (`ExitInput`)** now covers all four queue paths: vault and insurance withdraw, vault request and cancel,
  and insurance request. Insurance cancel uses `OwnedRecord` only. **Done.**
- **Item 1 (`OwnedRecord`)** reaches 4 files. Verify `accDataLenOffset` mentions are 195 → 184 → 180, out of ~181
  length triples estimated. Outside the exit paths, adoption is still minimal, so this is **Partial**. The
  ~150–200 LOC estimate was not realized (the f216be7 Verify delta is −1).
- **Item 3 (`HandlerPost`)** is unchanged since 8194adf: one use. Partial.
- **Items 9 (funding bundle) and 10 (shared SPL credit / signed-CPI forward)** are untouched. They were added in
  issue comments, not in the body, so "Closes #226" closes the body list only.
  - **Item 10 is still the largest open saving:** about 145–185 LOC.
  - The settlement scaffold duplicated across vault and insurance (§4) is also still there.

**LOC:** Verify is **41,419** at f216be7 (−7 from 41,426, by `git grep -c ""`), and INVARIANTS/PROOFS state the
same figure. Net across cee92d2 → f216be7 is **−517**, of which −506 is the Token-2022 relocation.

**Restoration:** none. The vault premises in §3 are unchanged by f216be7, and the 7 vault rows stay WEAKER.
