# Proof-ledger review: a0f0768 → b238c4d → 1618a1f (lean-svm d3694c1 → 8fc86db → 21c4b19)

Date: 2026-12-18. This review is read-only. It used `git show` / `git diff` in `/home/ubuntu/build-tree/read-bec5e1c`
(origin/main = 1618a1f) and `/home/ubuntu/build-tree/lean-svm` (fetched 21c4b19). Nothing was built. Commit and doc text
was treated as untrusted; every claim below was checked against the source.

Commits:

- 6501db9 "Prove Core custody across native account deletion and cover zero-quote vault burns" (lean-svm → 4cfe5c4)
- b238c4d "Prove matching market debit and classic SPL credit through linked insurance withdrawals" (lean-svm → 8fc86db)
- 1618a1f "Link insurance and buffer requests to delayed settlement through the committed receipt" (lean-svm → 21c4b19)

```
before (origin/main=b238c4d): 21 same, 13 changed, 24 missing-unreviewed, 156 replaced-ok, 546 replaced-WEAKER
after  (origin/main=1618a1f): 21 same,  0 changed,  0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER
```

Pins are written at origin/main = 1618a1f. The same pins also check clean at b238c4d (0 stale), so 1618a1f moved no
row fingerprint.

**Result.**

- **No row regressed at the Percolator level.** All 37 rows are re-verdicted EQUIVALENT or STRONGER (§1), with two
  residuals:
  - **Certified rows (13):** non-weaker except lean-svm `obs.runtimeAdm.host`, whose direction is not established (see
    Scope).
  - **`vault_cancel_dispatch_exists`:** `Funded` drops one user-avoidable case (§1). Two premise families were added:
  - the funding premises (`StepScope.funds`, `ExistingFunded`, `Funded`, `TransferFunds`);
  - a survival guard in `w.Frozen`.

  Both are forced by a **semantic change in lean-svm**: `commitTx` now deletes zero-lamport writable accounts. Both are
  accepted under the rule in §1.
- **No WEAKER row is restored** (§2d). The residuals were refreshed on 10 insurance/buffer exit rows and 7 vault exit
  rows.
- **#221 / #226 item 7 (reaping) is implemented in the model, so the `live` premise is gone.** The survival
  obligation moved into a per-step input-funding premise (§2a).
- **Verify is 41,407 LOC at b238c4d (+650) and 41,393 at 1618a1f (−14).** 40K is a soft cap. No other #226 item
  landed (§3).

## Scope

- **Program source: no change outside `Percolator/Verify`** in either commit. The changed files are Verify, docs and
  the lake pin.
- **ELF identity changed anyway.** In `TypedCertifiedIndex.lean`, 10 of 12 `expectedSize` / `expectedDigest` pins
  changed. Each binary is 80 bytes smaller (Core: 113,664 → 113,584, sha `29e04478…`). Governance and EvilMatcher are
  unchanged.
  - The cause is the lean-svm compiler.
  - **Ops note:** the certified bytes no longer equal the previously pinned bytes. Any deployed-hash comparison must use
    the new digests.
- **Forbidden constructs:** no added line, in Percolator or lean-svm, contains `sorry`, `axiom`, `admit`,
  `native_decide`, `implemented_by` or `unsafe`. The one lean-svm `unsafe` match is a doc comment.
- **lean-svm d3694c1 → 8fc86db is not a fast-forward.**
  - The 8 d3694c1 commits were rebased onto 55 other commits from 9e1783a, for a total of 63 commits, +19.8K / −5.0K
    lines in 109 files.
  - The changes that reach rows:
    - **`World.lean:1003` `commitAcctsGo`** writes `none` when the post-tx `lamports == 0` (ccad678, Agave reaping).
      Every row through `commitTx` / `executeChainTxn*` changes meaning, and the fingerprint misses it.
    - **`ExitViewAuto.lean` (new definitions):** `Funded` :172, `ExistingFunded` :190 and `TransferFunds` :209.
      `TransferFunds` = existing writable accounts have nonzero lamports, plus `amount < lamports` for writable native
      SPL accounts.
    - **`CertifiedAdmissibility.lean:361` `RuntimeAdmissibility`:** `access` and `host` now track a dirty set `D` over
      `ReachD`.
      - `ofGlobal` (:406) derives the new form from the old one only for syscall-free programs.
      - The `access` case of `ofGlobal` does not use `hNoSys`, so old `access` implies new `access`.
      - Only `host` needs `hNoSys`. For programs with syscalls (Core, all companions), the d3694c1 and 8fc86db `host`
        forms are **not formally compared**. This is the one open direction for the 13 certified rows.
      - It is still discharged per input by `FullCursorReplayCertificate.toRuntimeAdmissibility`.
    - **`ExecutionContract.lean:45` `RuntimeInputContract`** gains `cpiBaselineNone` and `callerOrigLensValid`.
      - Both are discharged for serialized top-level transactions (`of_serializeTxWithCpiSp`, :182).
      - The contract now explicitly excludes CPI-callee re-entry. So a nested Core call is never ELF-certified.
    - **`CursorSourceObligations.acc` / `.extra`** now take `BoundaryAddrsInAccountMem b.loads ctx x s` and
      `lowerPrivate ctx x` (`StrictElfDischargeCursor.lean`). They are premises of the certificate-path
      `certified_handler_forward_*` theorems, not of the 13 ledger rows.
    - **`CursorRuntimeInput`** loses `contract`, which callers now pass separately. `HostRespectsPrivate` gains the
      return-data handler. `privateRegion = spillRegion cert x`, and a new `hBelow` rodata bound was added.
    - **Runtime:** SPL `InitializeAccount3` now supports the native wSOL mint (#111).
  - **`CheckedDispatch.lean` lines 41–183** (`OpcodeInput`, `runEntry_ok_iff`, `CheckedElfWitness`, `CheckedElfExec`)
    are text-identical.
  - **`MessageLayer.lean` (`AgaveExternalIxStep`) and `ProgramTrace.lean` are unchanged.**
- **lean-svm 8fc86db → 21c4b19 is a fast-forward.** It is 4 commits, proof-only:
  - no definition changed;
  - two `private` theorems became public;
  - `readSized`, `activeWord`, `bytes_eq` and `word_eq` were added.
- **Tooling gap (standing, now material).** The checker does not fingerprint lean-svm, and it does not follow
  `w.Frozen` / `w.Inv` dot-notation. The reaping change altered `commitTx` under every row that reaches it.
  - A text-only sweep (statement text plus Percolator def names in the closure) found **at least** two unflagged
    ones. lean-svm defs hidden behind `type_of%` or wrappers (`Landed`, `HandlerPost`, `MktKept`) are not seen, so this
    is a lower bound:
    - `TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace` (OK);
    - `TypedGovernanceSpecs.gov_escrow_solvency_trace` (SAME; abstract `EscrowTrace`, unaffected).
  - The first is unaffected in substance: its proof file is not in the diff, and it gained no premise.

## 1. The 37 rows (pins at 1618a1f)

**Rule used for the funding premises.** An added premise is accepted as non-weakening only if all three hold:

1. It is on the **pre-state**.
2. It is **forced by the reaping `commitTx`**. Without it, the old conclusion is false for a zero-lamport input
   account.
3. It is **true of every real Agave state**:
   - Agave never stores a zero-lamport account.
   - An SPL native account always holds the rent reserve above `amount`.

`StepScope.funds` (`TypedChainComposition.lean:317`), `ExistingFunded`, `Funded` and `TransferFunds` satisfy the rule.
`FundedSite` (site state) and the post-commit survival facts in `linked_withdraw` do not. Those appear only on WEAKER
rows (§2b).

**Lifetime guard.** `w.Frozen c c' := AuthFrozen … (fun k => c'.accts k ≠ none)` (:337, `AuthFrozen` :216).

- Traces conclude `FrozenAlong` (:340): keys never deleted in the log.
- **Per step, a market can be deleted only by Op 19.** `core_dispatch_market_fields_kept`
  (`PromiseCoreWaveHandlersLiq.lean:1112`) proves that a deletion requires `o = closeAccount`.
- **Op 19 requires a resolved, drained market or an empty portfolio** (`handleCloseAccount_spec`,
  `AbstractSimpleSpecs.lean:642`).
- This is a fidelity change, not a user-flow loss.
- **Residual (low):** no trace theorem states "deleted only via Op 19". The per-step lemma does.

| Row | Verdict | Replacement | Why |
|---|---|---|---|
| `TypedCertifiedCore.certified_core_refines_dispatch_ok` / `_err` | STRONGER (kept) | self | ELF re-pin only. The `obs` premise was redefined in lean-svm (Scope). |
| 9 companion `certified_*` rows (EwmaOracle crank/init, LimitMatcher cancel, Matcher config/quote, OracleAdapter crank/init, OracleAmm config/quote) | STRONGER (kept) | self (+ spec) | ELF re-pin only; spec fingerprints unchanged. |
| `TypedCertifiedCore.certified_core_chain_step_preserves_globalInv` | STRONGER (kept) | self, `core_wave_handlers` | ELF re-pin. `hScope` now gives `StepScope` (funding: accepted). `CoreStepFacts`' `w.Frozen` is survival-guarded. |
| `TypedChainComposition.typed_of_exec` | EQUIVALENT | self | `TxVaultScope` now yields `StepScope` (accepted). |
| `TypedComposition.bounty_not_claimable`, `vault_never_insolvent`, `no_unauthorized_outflow` | EQUIVALENT | unchanged | Text unchanged. Steps commit with reaping and carry `StepScope.funds` (accepted). `core_wave_handlers` is still hypothesis-free. |
| `TypedComposition.programAgaveTrace_vault_never_insolvent` | EQUIVALENT | unchanged | `programAgaveTrace_preserves_globalInv` (:603) now concludes `∃ log, TypedChainTrace … ∧ FrozenAlong …` instead of `w.Frozen c0 cN` (lifetime guard). |
| `TypedEntrypointDispatch.core_entrypoint_protocol` | EQUIVALENT | unchanged | `scope` includes funding; the per-step `w.Frozen` is survival-guarded. |
| `op13` / `op14` / `op16` / `op17` `_constructive` | EQUIVALENT | unchanged | Each adds `funded : Funded c metas`. The metas are `crankMetas` (`PromiseCoreCranksFwd.lean:65`: dex/mkt/pfl, pinned by `CrankWire`), `windDownMetas` (`PromiseCoreWindDownFwd.lean:47`: mkt, `ha`) and `resolveMetas` (:332: dex/mkt, `hd`/`hm`), so every writable account already had to exist. `PromiseCoreCranksFwd.lean:387/:551`, `PromiseCoreWindDownFwd.lean:62/:345`. |
| `op19_closeAccount_dispatch_exists` / `_owner_dispatch_exists` | EQUIVALENT | `op19_closeAccount_constructive` (:136) | No premise added. Conclusion is now `CloseCommit` (`AbstractSimpleSpecs.lean:541`): source **deleted**, `acctOrEmpty(dest).lamports` = sum, and `CloseCommit.dest` (:546) recovers dest existence when the sum > 0. The old "src kept at 0 lamports" is false under Agave. |
| `TypedVaultCancelExists.vault_cancel_dispatch_exists` | STRONGER (kept, narrowed) | `vault_cancel_withdraw_exists` (:889) | `+funded : Funded c (exitMetas vault receipt owner ow tail)`. `exitMetas` (`PromiseVaultDelayedExitFwd.lean:66`) has a writable `owner` when `ow` and an arbitrary `tail`. **Lost case:** a cancel that lists an unfunded or nonexistent writable owner or tail account. Agave accepts such a transaction, so rule (3) fails for it. It is user-avoidable (`tail = []`, the owner pays the fee), and the conclusion is about the receipt and vault only. |
| `TypedInsCancelExists.ins_cancel_dispatch_exists` | STRONGER (kept) | `ins_buf_cancel_exists` (:237) | `+funded`. `cancelMetas` (`PromiseInsBufDelayedExitFwd.lean:231`) has a writable receipt only, and the receipt exists because `own` pins its owner to `pid`. Accepted; conclusion unchanged. |
| `TypedSimpleSpecs.handleCloseAccount_spec` | STRONGER (kept) | `AbstractSimpleSpecs.handleCloseAccount_spec` (:642) | `CloseCommit`, as for op19; no premise added. |
| `TypedSimpleSpecs.handleInitPortfolio_spec` | EQUIVALENT | same | `+ExistingFunded` (:195); `initPortfolio_effect` conclusion unchanged. |
| `TypedVaultSpecs.handleDepositCollateral_spec`, `handleWithdrawCollateral_spec` | EQUIVALENT | same | `include … funds` (`TransferFunds`); conclusions unchanged. |
| `TypedVaultSpecs.handleDepositCollateral_complete` | STRONGER (kept) | same | `+funds`. The reachable `SplPostGen` gains `credit` (`AbstractToken2022VaultCpiTypes.lean:166`). |
| `TypedCoreLiveOpsDischarge` / `TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws` | EQUIVALENT | `handleWithdrawInsurance_gen`, `law_withdraw` | `marketTransfers … funds` (accepted). `MarketTransferSpecs` and `law_withdraw` unchanged. |
| `TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws` | STRONGER (kept) | `core_op_mktStepLaws` (`PromiseCoreMktInsLaw.lean:145`) | `VaultSeedScope → StepScope` (accepted); conclusion unchanged. |
| Incentives / Insurance / PercolatorVault `entry_ok_iff` | EQUIVALENT | `dispatch_eq_of_opcode`, `certified_*_sound` | `certified_*_sound` changed only in its ELF pin. |

The verdicts and reasons are in `make_replacements.py`, section `a0f0768..b238c4d`.

## 2. Open items from the a0f0768 review

### (a) `reaped_trace_safety`'s `live` premise: DISCHARGED by modeling, then RELOCATED to input funding

- **Modeled in lean-svm.** `commitTx` reaps (`World.lean@8fc86db:1003`). `commitTx_reaped_reserializes_empty`
  (:1874) shows that a reaped key re-serializes as an empty System account.
- **The parallel trace is deleted in Percolator.** `reap`, `ReapedTrace`, `reap_inv` and the `live` premise are gone
  (`PromiseCoreCompiledBridge.lean`, −70).
- `reaped_trace_safety` (:107) is now stated over `TypedChainTrace` with only `w.Inv c`. `close_reaped` (:91) uses
  `commitTx` directly.
- **The obligation moved, it was not removed.** Each live step needs `StepScope.funds : TransferFunds c metas`.
  - It is a pre-state input fact, and it is broader than "DEX and vault survive" (every existing writable account).
  - DEX and vault survival is **derived** from it.
  - This is better than `live`, which was a post-state assertion about the log.
- **Why it is not an invariant.** `AgaveExternalIxStep` (`MessageLayer.lean:358`, unchanged) constrains only accounts
  that the external program does not own: they stay `some` with lamports non-decreasing. Accounts that the external
  program owns, and new accounts, are unconstrained, and may be zero-lamport `some`. So "all stored accounts have
  nonzero lamports" is not preserved and cannot be assumed once at `c0`.
  - **Recommendation (cheap, Agave-faithful):** add `reaped : ∀ k a, c'.accts k = some a → a.lamports ≠ 0` to
    `AgaveExternalIxStep`, or reap in it. Then `TransferFunds.existing` becomes a trace invariant from `c0`, and the
    per-step premise is needed only for `reserve` (native SPL).
- **Frozen is now per-lifetime** (§1). README and PROOFS:1514-1527 (b238c4d; :1520 at 1618a1f) describe this honestly, including "no increasing
  market IDs on re-creation".

### (b) Insurance/buffer linked withdraw: `CoreReady.callee` STILL ASSUMED; the market post-facts are still premises

- **`CoreReady.callee`** (`PromiseInsBufWithdrawFwd.lean:442` at b238c4d, :446 at 1618a1f) is unchanged. It assumes that
  `v.cpiHandler u.mem inv = (0, prop)`, i.e. that the nested Core call succeeds.
- **`linked_withdraw`** (:639 at b238c4d, :667 at 1618a1f) still assumes three post-commit facts about the market: nonzero lamports,
  the same owner and the same data length.
- **New in b238c4d:**
  - **`Registered.installed` is removed (discharged).** The start state is `serializeTxWithLinkedCpi …`, and `CfgEq`
    carries `cpiHandler` and `linkedCalleeProgs` to the site.
  - **New site premise `FundedSite` (:502 at b238c4d, :506 at 1618a1f):** callee-view `TransferFunds` on the **existential site state**. It does
    not meet the §1 rule; it is dischargeable from entry funding but is not discharged.
  - **New conclusion: the classic SPL destination credit,** `(b.acct dest).splAmount + exitAmount = committed amount`.
    It comes via `linked_core_credit` (`PromiseLinkedCoreCpi.lean:372`) and requires seven premises:
    - Core is in `linked`;
    - the token program is classic;
    - the destination is non-duplicate and has size 165;
    - three post-state survival facts hold for the destination.
- **1618a1f.**
  - `Ready` splits into `Entry` (:94, account checks) and `Ready extends Entry` (:127) (`enough`, `covered`, `mature`, `payable`,
    `floor`).
  - `linked_withdraw` (:667) now returns `Settlement … amount` (:641, a definition; same content). `Registered` is at
    :602.
  - New `delayed_settlement` (:746, with `quote` :723): a committed request `ExitStep`, the wait to unlock, and then, for any later serialized
    withdraw whose `Entry` holds with a positive `quote` (live cash against the **request-time cap**), the
    `Settlement`. It is a genuine request→wait→settle chain through the committed receipt.
  - **It inherits `CoreReady.callee`, `FundedSite`, `Registered` and the post-state survival premises** through
    `Settlement`.
  - **`Entry` and the positive quote are premises on the post-wait serialized state.** They are entry-checkable, but
    the theorem does not derive them from the request.
  - `TypedInsCpiForward.lean` −79: `marshal_stage` was removed and its proof was moved into lean-svm 21c4b19
    (`afterSeeds`, `marshalLayout_metaFlags` made public). This is relocation.

### (c) Vault `AtCore.finish` / `MarketChecks`: unchanged for positive payouts; the zero-quote case is now closed

- **`AtCore.finish`** (`PromiseVaultPayFwd.lean:623`) still takes three premises:
  - `called` (:624): the signed Core transfer succeeds;
  - `fits` (:626);
  - `safe` (:627).
- **`MarketChecks`** (:198) is still discharged only for idle portfolios (`Ready.idleChecks` :207,
  `idle_reaches_core` :616).
- **New in 6501db9:**
  - `Ready.payable` and `Ready.value` are dropped.
  - `paying_reaches_core` (:605) takes `pos : pay > 0`.
  - `dust_burn` (:594) proves `handleWithdrawVault … = .ok () t` plus `Debited` (share/pending debit, receipt
    close/reduce, capital and locked margin preserved) for `pay = 0`. It needs no transfer and has no Core-success
    premise.
  - So the zero-payout gap from the a0f0768 review is closed.

### (d) Restored WEAKER rows: **none**

| Group | Status |
|---|---|
| Insurance/buffer exit (10 rows: `*_payment_exists`, `handleWithdraw*_end_to_end`, `ins_withdraw_dispatch_end_to_end`) | Closer: the SPL credit (b238c4d) and request→settle chaining (1618a1f). Still WEAKER: nested Core success assumed (`CoreReady.callee`), `FundedSite` on the site state, conditional conclusions behind post-state survival facts, not ELF-level. Residual refreshed. |
| Vault exit (7 rows refreshed) | `dust_burn` covers only zero quotes. For positive payouts, `called` / `fits` / `safe` and idle-only `MarketChecks` remain. Residual refreshed. |
| Cross-program / 6-program | `progAdm` gains `ExistingFunded` for the matchers. `CoreRely` is still a `progAdm` premise. `vNavZero` / `reservedZero` / `insFronted` are unchanged. |
| Pool-NAV / buffer trace | `PromiseCoreMktInsLaw.lean`: only the `StepScope` threading changed (−10/+10). |
| S10 trace / Token-2022 trace | `Token2022Trace` now carries a log and concludes `FrozenAlong`. Global-invariant preservation for Token-2022 is still WEAKER. |

No row was remapped.

## 3. #226 abstraction items

| # | Item | Status |
|---|---|---|
| 7 | Reaping as runtime semantics | **Done.** It is in lean-svm `commitTx`. Percolator's `ReapedTrace` / `reap*` were deleted (−92 lines in `PromiseCoreCompiledBridge`). `AuthFrozen` is restated per lifetime, as #226 predicted. |
| 1 | `OwnedRecord` | Not started (no hits in either tree). |
| 2 | Generic certified wrappers | Not started. The 10 `TypedCertified*` files changed only in their ELF pins. |
| 3 | `ExitInput` | Not started. 1618a1f's `Entry` is a per-module split, not the shared scaffold. |
| 4 | Token-2022 mirror relocation | **Opposite direction.** `AbstractToken2022VaultCpi` grew by +211 (`ForeignFunds`, `credit_word`, `MirrorTransferPrep.credit` / `.balance` / `.foreign`) to carry lamports through the mirror CPI under reaping. |
| 5 | `HandlerPost` reuse | No new refolds. `HandlerPost` itself gained `StepScope`. |
| 6 | `queue_refines` | Not started. |
| 8 | Trivial helpers | No change. |

## 4. Slop and LOC

- **+650 net at b238c4d** (+1,447 / −797 in Verify):
  - `AbstractToken2022VaultCpi` +211: lamport writeback through the Token-2022 mirror under reaping;
  - `PromiseInsBufWithdrawFwd` +85 and `PromiseLinkedCoreCpi` +82: SPL credit, `Payout`, `linked_core_credit`;
  - `PromiseVaultPayFwd` +43: `dust_burn`;
  - `AbstractVaultSpecsFinalize` +43: `TokenEffectGen.funding`, `withFrame` generalization;
  - `AbstractSimpleSpecs` +39: `CloseCommit` and threading `funded`;
  - `PromiseCoreWaveHandlersSimple` +37;
  - about 25 files of +2 to +22 lines that thread `funds` / `funded` arguments;
  - offset by −70 in `PromiseCoreCompiledBridge`.
- **−14 at 1618a1f:** +84 `PromiseInsBufWithdrawFwd` (`delayed_settlement`, `quote`, `Entry`) against −79
  `TypedInsCpiForward` (moved to lean-svm).
- **New undischarged premises:**
  - **`StepScope.funds` on every live trace step.** It is per step, and it cannot become an invariant until
    `AgaveExternalIxStep` models reaping (§2a). This is the top abstraction item.
  - **`FundedSite`** (site state; dischargeable from entry funding but not discharged).
  - **Post-state survival facts** on the market and the destination in `linked_withdraw` / `Settlement`. Six in
    total; dischargeable from funding plus the frame, but not discharged.
- **Duplicated machinery:**
  - The funding argument is threaded by hand through about 30 handler lemmas. One `ExistingFunded`-carrying bundle
    (for example a field of `Slots` / `TxSlotBundle`) would remove most of the +2 to +10-line edits.
  - `payout_credit` and `market_change` (`PromiseLinkedCoreCpi`) repeat the same `run.view` / restore / `words`
    prelude, now factored only partly (`CoreCpiRun.view`, `calleePtr`).
- **No conditional or vacuous theorems were found** beyond those listed. The docs (PROOFS §7.5, "Account lifetimes")
  state the conditions accurately.

## Files

- `proof-ledger/make_replacements.py`: new section `a0f0768..b238c4d`. It holds the 37 verdicts, 10 insurance and 7
  vault WEAKER residual refreshes, and the verdict rule.
- `proof-ledger/replacements.tsv`: regenerated, pins at 1618a1f.
