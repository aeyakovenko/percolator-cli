# Proof-ledger review: efc1e78 → 7bc5673 (lean-svm 53bd4be → 82342d3)

Two upstream commits on origin/main:

- **7497164** "Carry native reserves through eleven direct Core handlers and close refunds" (parent efc1e78). lean-svm pin
  53bd4be → cc00a50.
- **7bc5673** "Derive insurance CPI caller checks and use nested execution in both withdrawal proofs" (parent 7497164).
  lean-svm pin cc00a50 → 82342d3.

```
LEDGER efc1e78: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (previous review)
LEDGER 7497164: 21 same, 0 changed, 1 missing-unreviewed, 192 replaced-ok, 546 replaced-WEAKER
LEDGER 7bc5673: 21 same, 0 changed, 1 missing-unreviewed, 192 replaced-ok, 546 replaced-WEAKER   (before this review)
LEDGER 7bc5673: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (after re-pin)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`. Nothing was built. Line numbers are at 7bc5673 unless stated.
`IBW` = `Percolator/Verify/PromiseInsBufWithdrawFwd.lean`, `DF` = `PromiseCoreDebitFwd.lean`,
`PCB` = `PromiseCoreCompiledBridge.lean`, `VPF` = `PromiseVaultPayFwd.lean`.

**Result.**

- **#228 has real but partial progress. No row is restored.**
  - **What 7bc5673 fixes.** `Settlement` (IBW:811) no longer contains `CoreReady →` or `FundedSite →`. `linked_withdraw`
    (:830) and `delayed_settlement` (:910) now go through `Settlement.of_inputs` (:817), which is applied.
    - The 8 `CoreCaller` fields are now derived from a new pre-state bundle, `PoolSigner b start` (:690).
    - Nested Core success comes from `CoreCaller.ready` (:634).
    - `FundedSite` comes from `fundedSite_of_ledger` (:763).
    - The `total`/`balance` debit guards and the vault PDA are now read on the Core input, not on partially debited states.
  - **What is still assumed.** `DebitInputs … site` (IBW:628) is still a premise of the shipped statement. It quantifies
    over every CPI wire state `u` and the marshalled callee input, and `Payment.accounts` is on the ledger-staged state.
    These are MID states, so REVIEW-1618a1f rule 1 still fails.
  - **The delayed path.** `LedgerFunds`, `CallKeys`, `PoolSigner` and `Entry` apply to the post-wait chain `next`, not
    to the journey pre-state.
  - **Ledger rows.** The 10 insurance/buffer rows stay WEAKER, and their residual text is refreshed.
- **#229 has partial progress.** `LedgerTrace.handler` (PCB:168) replaces `.classic`. It derives `NativeAccounting` for
  11 direct Core ops plus the 7 classic-SPL vault ops.
  - Still not covered: `initDex`, `liquidate` (Op 12), `tradeWithMatcher`, the 7 token ops on Token-2022, and
    external SPL steps (`token`).
  - `.core` still carries `accounting`, and `LedgerTrace.handler` has no caller.
- **#230 has no change.** `PromiseVaultPayFwd.lean` and `TypedVaultCpiForward.lean` are untouched, so `Admitted`,
  `CalleeFunds`, `ExitGate` and `MarketChecks` remain.
- **#231 has one small item done.** The `CfgEq` / `PrivPres` / `LinkPres` / `writeU*_{cpi,link,priv}` kit was deleted
  from `AbstractInsuranceSpecs` in favour of the lean-svm `CfgEq` API.
  - The other items are not done: the funding bundle, the shared SPL credit lemma, the vault scaffold, and the three
    nested-success copies (the vault `Admitted` copy remains).
  - The auditability script is still not run by a build.
  - Verify grows anyway.
- **The missing-unreviewed row is EQUIVALENT.** It is `compiled_sweep_resolved_fields` → `sweep_dust_spec`. Only the
  section context changed: an unused `{retire : Bool}` was dropped. The row is re-pinned.
- **The lean-svm bump is not purely additive this time.** `CfgEq` gained a sixth conjunct (`cpiBaselineMem.isSome`
  preserved).
  - All Percolator uses are conclusion-side (no theorem binds a `CfgEq` hypothesis).
  - `CheckedDispatch`, `CertifiedAdmissibility`, `World` and `Compiler/*` are untouched.
- **No new WEAKER statement, no forbidden construct, and no new distinct finding.**
- **Verify grows to 42,137 LOC (+118)** in 98 files. That is 2,137 over the 40K goal.

## 1. The stale fingerprint (missing-unreviewed row)

`explain_tdeps(efc1e78 → 7497164)` on `PromiseCoreWaveHandlersTrade.sweep_dust_spec`:

```
stmt equal: True   ctx equal: False   reachable definitions changed: (none)
-variable {n : Nat} {b : TxSlotBundle …} {i : Fin n} {R : Market → Market → Prop} {dex : Pubkey} {retire : Bool}
+variable {n : Nat} {b : TxSlotBundle …} {i : Fin n} {R : Market → Market → Prop} {dex : Pubkey}
```

- **Why the context changed.** `TradeKey` now takes the op `o` instead of `retire`, and it gained a
  `clear : DirectOp o → … ¬ NativeAccount` field.
- **Why it does not matter.** `sweep_dust_spec` binds its own `d m p lp s0 s s' D M H L` and mentions none of the
  section variables, so Lean never included `retire`.
- **Verdict: EQUIVALENT** (row verdict unchanged). Re-pinned to `sweep_dust_spec@e5198a15eb78`.

## 2. #228: premise table for the final insurance/buffer theorems at 7bc5673

The shipped statements are:

- `linked_withdraw (h : Ready start …) (tag) (nd) : Settlement … (exitAmount start …)` (IBW:830).
- `delayed_settlement … : ∃ t next, ExitStep … ∧ … ∧ ∀ b, Entry st … → … → Settlement … (quote b st ticket)` (IBW:910).

`Settlement` (IBW:811) is defined as:

```
∃ site, AtCore start … site ∧
  (LedgerFunds c → CallKeys b → PoolSigner b start →
    DebitInputs start … reg d fb linked caller stack site →
    Payment …)                                    -- Payment := Registered (key 9) … → ∃ post, dispatch ok ∧ market debit ∧ (classic SPL credit)
```

Classes: PRE (input ledger / serialized start), CFG (registry / program configuration), MID (a state the handler itself
produces), and assumed-behaviour (assumes a run succeeds).

| Premise | File:line | Class | At efc1e78 | At 7bc5673 |
|---|---|---|---|---|
| `Ready start …` (`Entry` + amounts, maturity, value, floor) | IBW:125 | PRE | same | same |
| `tag` (opcode 2), `nd` (market nonDup) | IBW:832-833 | PRE / CFG | same | same |
| `LedgerFunds c` | IBW:813 | PRE (ledger). On the delayed path it is `next` = post-request + wait | only via uncalled `of_inputs` | **in `Settlement`, used** |
| `CallKeys b` (7 forwarded keys exist) | IBW:686 | PRE | uncalled `of_inputs` | **in `Settlement`, used** |
| `PoolSigner b start` (`derive`: pool PDA from its own seed fields; `curve`: off-curve; `data`: slots 3,4,5,7 not executable) | IBW:690-697 | PRE (new) | n/a | **new; replaces MID `CoreCaller`** |
| `CoreCaller … site` (8 fields: caller views, distinct, writable, slots, pid length, pda, curve, `base = none`) | IBW:427 | was MID | premise via `CoreReady` | **derived** by `PoolSigner.staged` (IBW:706). It uses lean-svm `CpiFunding.callerKey/callerAccount/callerSlot/callerWritable/callerDistinct` and `CfgEq.untracked` (new `baseline` conjunct) |
| `CoreReady.callee` (nested Core success) | IBW:440 | assumed-behaviour | `CoreReady →` in `Settlement` | **derived** by `CoreCaller.ready` (IBW:634) → `DF.invoke` (DF:328) |
| `FundedSite … site` (`CalleeFunds` at the wire) | IBW:501 | MID | `FundedSite →` in `Settlement` | **derived** by `fundedSite_of_ledger` (IBW:763) |
| `DebitInputs … site` | IBW:628 | **MID** | uncalled `of_inputs` | **still a premise** of `Settlement` |
| ↳ `Inputs.safe` (no indirect reentrancy) | DF:319 | MID (CPI invocation on `u.mem`) | same | same |
| ↳ `Inputs.bounds` / `sizes` (marshal bounds, info `dataLen`) | DF:320-322 | MID (`u.mem`) | same | same |
| ↳ `Inputs.ready → Checks s` (23 fields: valid, len, nonDup, signer, writable, owners, sizes, magics, dex/authority/token/mint/vault keys, mint/vault owners, distinct, positive, cash/total/balance) | DF:77-100 | MID (marshalled callee input) | `total`/`balance` were on the partially debited `firstDebit`/`secondDebit` | **on the callee input `s`** (equivalent value via the new `Checks.guards` frame, DF:137); still MID |
| ↳ `Payment.accounts : TransferInputsGeneral staged …` | DF:223-224 | **MID** (after the three ledger writes) | same | same |
| ↳ `Payment.derived` / `curve` (vault PDA) | DF:225-227 | MID (callee input) | on `staged`, plus a `seed` field | on `s`; `seed` **derived** (DF:240) |
| `Registered (key 9) reg fb caller stack` | IBW:616, :796 | CFG | same | same |
| SPL-credit antecedents inside `Payment`: Core ∈ `linked`, slot 8 = `splTokenProgId`, `nonDup dest`, dest size 165 | IBW:802-804 | CFG (`linked`) / PRE (the rest) | same | same |
| Delayed request step: `LocalTxSetup`, `signed`, `auth` (owner signs), `Funded c req`, `RequestReady`, `idle` | IBW:911-913 | PRE on the journey pre-state `c` | same | same |
| Delayed payout-tx premises: `Entry st`, `tag`, `key`/`nonDup`, `le`, `quote > 0`, `floor` | IBW:921-924 | PRE of the payout tx (post-wait state) | same | same |

- **Before (efc1e78):** `CoreReady → FundedSite → Payment`. That is assumed-behaviour (nested success) plus MID.
- **After (7bc5673):** `LedgerFunds → CallKeys → PoolSigner → DebitInputs → Payment`. That is PRE + PRE + PRE + MID.
  The assumed-behaviour premise is gone.
- **How the two statements compare.** Given `Entry`, the old `Settlement` implies the new one, through the `of_inputs`
  derivation. The new one does not imply the old one.
  - **Against efc1e78's shipped statement:** the new statement is not strictly stronger. It assumes `DebitInputs`
    instead of `CoreReady` (nested success) and `FundedSite`.
  - **Against efc1e78's best derivable form** (`of_inputs`: `CoreCaller → DebitInputs → Payment`): the new statement
    trades MID `CoreCaller` for PRE `PoolSigner` and drops `seed`.
  - So this is a premise swap toward the pre-state, not a pure strengthening.
- **What happened to the old form.** The commit-level `CoreReady → FundedSite → Payment` form is no longer exported.
  - It exists only as the inline `run` argument to `of_inputs`.
  - `paying_withdraw` (IBW:455) is dispatch-level only.
  - `Settlement.of_ledger` is deleted (no caller).
  - `of_inputs` is now the introduction rule for `Settlement`.

**Answer to #228's two asks:**

1. **Restated via `of_inputs` / no `CoreReady →` / `FundedSite →`: YES.**
2. **`CoreCaller` / `DebitInputs` derived from pre-state:** `CoreCaller` **YES**, via `PoolSigner`, which is an extra
   pre-state bundle beyond the issue's `Ready ∧ LedgerFunds ∧ CallKeys ∧ Registered`. `DebitInputs` **NO**. The
   upstream commit message says so ("The marshalled checks and staged SPL transfer remain explicit"), and PROOFS §6.9
   lists `DebitInputs` as an input.

**Why the 10 rows are not restored.**

- The baselines concluded payment unconditionally.
- An LP cannot discharge `DebitInputs` from the input ledger without a bridging lemma from serialized `start` to the
  marshalled callee input. The data are the same caller accounts copied through `stage_forward` / marshal, so the
  bridge is feasible; it was not written.
- On the delayed path, `LedgerFunds next` would also need `LedgerTrace` to carry funding across the request and wait
  steps.

The residual text is refreshed in section `efc1e78..7bc5673` of `make_replacements.py`.

## 3. #229 / #230 / #231 per-op status

### #229: NativeAccounting (7497164)

- **The new definition.** `DirectOp o := o.code ∉ tokenOpCodes ∧ o ≠ .initDex ∧ o ≠ .liquidate ∧ o ≠ .tradeWithMatcher`
  (`PromiseCoreWaveHandlers.lean:116`).
- **The new conjunct.** `StepBoth` gains a fifth conjunct, `DirectOp o → NativeAccounting c c'` (:120-123). It is
  projected by `HandlerBoth.accounting` (:139).
- **How it is proved.** The proof uses lean-svm's new `CreditFrame` (`AccountFunding.lean@82342d3`), which is
  `AccountFrame` plus "clean keys only gain lamports", together with `NativeAccount.exclude` (a dirty slot whose
  committed size is ≠ 165 is not native).
- **Close refunds.** `closeAndCommit` now proves that the destination's lamports grow (`credit`), and it rules out the
  deleted key.
- **The trace rule.** `LedgerTrace.handler` (PCB:168-184) takes
  `op : DirectOp o ∨ TokenOp o ∧ slotKey ms 6 = splTokenProgId` and derives `accounting` from `nonVault_handlerBoth …
  .accounting` or `vaultOps_accounting`. `LedgerTrace.classic` is deleted (subsumed).

| Core op | `accounting` premise on `LedgerTrace.core` |
|---|---|
| createMarket, updateOracle, initPortfolio, refreshLeg, trade, clearDeadLeg, startWindDown, resolveMarket, claimResolved, closeAccount, setPortfolioMatcher (11) | **derived** (`LedgerTrace.handler`, `DirectOp`) |
| depositCollateral, withdrawCollateral, depositInsurance, withdrawInsurance, claimReward, depositBuffer, withdrawBuffer with classic SPL (7) | **derived** (`LedgerTrace.handler`, `TokenOp ∧ token`; since 65e5493) |
| the same 7 ops with Token-2022 at slot 6 | **still needed** |
| initDex (creates the vault token account) | **still needed**. `stepFacts_of_avoid` takes `clear` only for `o ≠ .initDex`, and `initDex_finish` passes `(ne rfl).elim` |
| liquidate (Op 12; fee SPL transfer) | **still needed**. `liq_fee_commit` closes the new conjunct as `(h.2.2.1 rfl).elim`, which is vacuous, and still discards the `tok_commit` readback |
| tradeWithMatcher (matcher CPI) | **still needed** (excluded from `DirectOp`; `matcherStep` closes it vacuously) |
| external SPL Token steps | `.external` `token` premise (PCB:132-133) unchanged |

- **What still makes this partial.** `LedgerTrace.core` (PCB:135-142) still accepts any `accounting` for every op, and
  `LedgerTrace.safety` (PCB:188) quantifies over all traces.
- **`LedgerTrace.handler` has no caller.** A grep for `LedgerTrace` outside PCB at 7bc5673 finds only PROOFS.md.
- **Docs.** PROOFS.md:1615-1622 describes this coverage accurately: "covers eleven `DirectOp` handlers plus all seven
  classic SPL vault operations", and it lists DEX initialization, liquidation and matcher trades as excluded.

### #230: vault

There is no diff in `PromiseVaultPayFwd.lean` or `TypedVaultCpiForward.lean` (efc1e78..7bc5673). `Paid` (VPF:829-840)
still assumes the following:

- `Admitted` (nested Core success);
- `CalleeFunds`;
- `site.cpiHandler = runtime`;
- `linkedCalleeProgs`;
- `Registered`;
- `ExitGate`;
- `MarketChecks` (idle only).

The insurance derivation (`PoolSigner.staged` + `CoreCaller.ready`) has no vault twin, so the 7 vault rows stay
WEAKER and their residual is unchanged.

### #231: proof-size leftovers

| Item | Status at 7bc5673 |
|---|---|
| Funding bundle (~66 hand-threaded `funds`) | open |
| Shared SPL credit + generic signed-CPI forward lemma | open (lean-svm gained `CpiFunding.caller*` helpers, which are used only by the insurance path) |
| Duplicate request→wait→settle scaffold (vault vs insurance) | open |
| Three copies of nested-Core-success | **narrowed on the insurance side.** `CoreReady.callee` is now produced only by `CoreCaller.ready`. The vault `Admitted` copy remains |
| Auditability (`DispatchStatements.lean`) | unchanged since efc1e78: not run by `build-and-test.sh`, Core not covered |
| (this commit) dedupe | `AbstractInsuranceSpecs` local `CfgEq` / `Kit.PrivPres` / `Kit.LinkPres` / `cfgEq_of_swap` / `writeU{32,64}_{cpi,link,priv}` deleted (−14 public decls) in favour of lean-svm `CfgEq.{refl,trans,mulDiv64,pubkeyCopy,zeroWords,writeBytes,untracked}` |

## 4. Ledger verdicts

- **`TypedResolveWinnerHaircut.compiled_sweep_resolved_fields`: EQUIVALENT** (§1). It is re-pinned.
- **The 10 insurance/buffer rows stay WEAKER, with their residual refreshed** (§2):
  - `certified_insuranceModule_withdraw_{buffer,insurance}_payment_exists`
  - `handleWithdraw{Buffer,Insurance,K,}_end_to_end`
  - `ins_withdraw_dispatch_end_to_end`
  - `handleWithdrawK_payment_exists`
  - `insurance_withdraw_{buffer,insurance}_payment_exists`
- **The 7 vault rows stay WEAKER, and their text is unchanged.**
- **The regenerated `replacements.tsv` was diffed** (old_name, new_names, verdict, reviewed_fp) against efc1e78. Only
  two things changed:
  - The `sweep_dust_spec` pin.
  - The two `TypedTokenOwnerPin.{InvocationOwnerPin,OwnerPin}.classic` `reviewed_fp` values, which went from
    `f3bdda4de484` back to `-`. `LedgerTrace.classic` was deleted, so the short-name collision from REVIEW-efc1e78 §3 is
    gone. This is cosmetic.
- After the re-pin the checker reports `origin/main` = 7bc5673: 21 / 0 / 0 / 193 / 546, with 739 rows.

## 5. lean-svm 53bd4be → 82342d3

| Commit | File | Change |
|---|---|---|
| cc00a50 | `AccountFunding.lean` +81 | New `structure CreditFrame extends AccountFrame` with `credit` (clean keys only gain lamports); `CreditFrame.accounting`; `ExistingFunded.{creditFrame,slotCreditFrame,mixedCreditFrame,dataCreditFrame}`; `NativeAccount.exclude`. |
| 82342d3 | `TxCpiFrameAuto.lean` | **`def CfgEq` gains `t.cpiBaselineMem.isSome = s.cpiBaselineMem.isSome`.** It also gains named projections, `writeBytes`, `untracked`, `mulDiv64`, `pubkeyCopy` and `zeroWords`. |
| 82342d3 | `TxCpiWallAuto.lean` | `cpi_keeps_cfg` is re-proved directly (it now also proves the baseline conjunct). `cpi_keeps_meta` is derived from it. Statements are unchanged. |
| 82342d3 | `CpiFunding.lean` +43 | `callerKey`, `callerAccount`, `callerSlot`, `callerWritable`, `callerDistinct` from `TxSlotBundle` + `TxInv`. |

- **The `CfgEq` change strengthens a definition.** Percolator uses `CfgEq` only as a conclusion or as an internal
  `have`. A grep for binder `: CfgEq` hypotheses at 7bc5673 finds none outside a `show`, and `AtCore` is produced by
  `paying_withdraw_reaches_core`. So no Percolator statement got weaker.
- **Untouched:** `CheckedDispatch`, `CertifiedAdmissibility`, `World` (`commitTx`) and every `Compiler/*` file.
- **Forbidden constructs:** none were added in either repo (diff grep for
  `axiom`/`sorry`/`admit`/`native_decide`/`partial`/`unsafe`: 0 in each).

## 6. Public statement diff (indexer, all public decls)

**efc1e78 → 7497164:**

- **Removed:** `LedgerTrace.classic`.
- **Added:** `LedgerTrace.handler` and `HandlerBoth.accounting`.
- **Statement text changed:**
  - `stepFacts_of_avoid` and `commit_quad_tail` now take `CreditFrame` plus a `clear` hypothesis.
  - `stepFacts_slot` now takes the committed lookup and size of the slot.
  - `TradeKey.{portfolio,market}`, `commit_slots` and `matcherStep` changed.
  - All of these are internal lemmas whose every caller discharges the new hypotheses. They are not ledger targets.
- **Fingerprint moved with unchanged text: 53 theorems**, classified per name by context equality and `explain_tdeps`:
  - **Section context only (16; no reachable def changed):** `ClaimRel.refl`, `Keep.{bufAuth,dm,refl,trans}`,
    `{claimResolved_dex,clearDeadLeg,refreshLeg}_auth_spec`, `close{Long,Short,}_rel`,
    `dustSweepSpec_{buf,indep,props}`, `settle_dm`, `sweep_dust_spec`, `sweep_keeps`. The section dropped the unused
    `{retire : Bool}` (§1), so these are EQUIVALENT.
  - **Conclusion side, STRONGER (29):** these produce `StepBoth` / `HandlerBoth`, which gained the conjunct
    `DirectOp o → NativeAccounting`.
    - The `*_both` theorems: `createMarket`, `updateOracle`, `initPortfolio`, `initDex`, `startWindDown`,
      `resolveMarket`, `setPortfolioMatcher`, `closeAccount`, `claimResolved`, `clearDeadLeg`, `refreshLeg`, `trade`,
      `tradeWithMatcher`, `liquidate`, and `nonVault_handlerBoth`.
    - The rest: `closeAndCommit`, `initDex_finish`, `pres_of_cpiFree`, `stepFacts_dexMkt`, `dmpEntry`, `dmpStep`,
      `DmpEntry.finish`, `quadStep_of_slots`, `liq_{body,entry,takeover}`, `liquidate_both_and_auth`,
      `liq_fee_commit`.
    - For `initDex`, `liquidate` and `tradeWithMatcher` the new conjunct is vacuous, because they are not `DirectOp`.
  - **Premise side (5):** `HandlerBoth.{buf,dex,kept,pres,rel}` take `HandlerBoth` as a hypothesis. They are
    projections of other conjuncts, and every producer proves the new conjunct, so nothing is lost.
  - **Indexer closure artifact (3):** `core_dispatch_foreign_kept`, `core_dispatch_token_foreign_kept` and
    `handler_foreign_kept`. Their closure newly reaches the *unchanged* defs `AccountDb` / `LiveOp` / `TypedWorld` /
    `TAG_DEX_VAULT` (`- → fp`), so they are EQUIVALENT.

**7497164 → 7bc5673:**

- **Removed:** 13 `AbstractInsuranceSpecs` kit decls (§3) and `Settlement.of_ledger`.
- **Added:** `PoolSigner.staged`.
- **Statement text changed:** `DF.data_only` drops the unused `which` and `k`, and `Settlement.of_inputs` changed (§2).
- **Fingerprint moved: 22 theorems.**
  - **`CfgEq` only (10):** `Kit.{commitExitFrame,exitCapOfRun,ins_clock_cpi,peel_receipt_init,withdrawCooldown}`,
    `ins_clock`, `peel_accs7_alloc`, `fundedSite_of_ledger`, `paying_withdraw`, `paying_withdraw_reaches_core`,
    `stage_forward`.
    - The local 3-conjunct `AbstractInsuranceSpecs.CfgEq` was replaced by lean-svm's 6-conjunct one. It is in the
      conclusion (or in `AtCore`, which is a conclusion), so these are STRONGER.
    - `fundedSite_of_ledger` takes `AtCore` as a hypothesis. That is premise-side, but its only producer,
      `paying_withdraw_reaches_core`, proves it.
  - **`Bucket` only (2):** `insurance_draw` / `buffer_draw`. The definitional equalities are unchanged; `Bucket`
    gained proof fields. EQUIVALENT.
  - **Premise side through `Checks` / `Payment` (4):** `dispatch_paid`, `linked_paid`, `invoke` and
    `reaches_transfer` (plus `dispatch_draw` through `Bucket`/ctx). Their `Checks` / `Payment` premises are
    equivalent-or-weaker: the guards are on `s` with the same value, and `seed` was dropped. So these are STRONGER.
  - **`depositK_run` (ctx only):** the section's `open` line changed. EQUIVALENT.
  - **`CoreCaller.ready`, `linked_withdraw` and `delayed_settlement`:** covered in §2.
- **No new WEAKER and no slop.**

## 7. LOC

- **Verify: 42,019 → 42,054 (+35, 7497164) → 42,137 (+83, 7bc5673)**, measured with `git grep -c ""` over
  `Percolator/Verify/*.lean`, in 98 files. INVARIANTS:17, PROOFS:33 and README:16 all state 42,137.
- The stack is **2,137 over the 40K goal**, and +718 since f216be7.
- The growth replaces assumptions with derivations (`CreditFrame` plumbing, `Checks.guards` / `prefix` frames, and
  `PoolSigner.staged` +~70).
- 7bc5673 numstat:
  - `AbstractInsuranceSpecs` +69/−43 and `AbstractInsuranceSpecsModel` +9/−42.
  - `PromiseCompanionFootprints` +4/−13.
  - `PromiseCoreDebitFwd` +80/−46 and IBW +97/−32.
- The kit dedupe saves only about 16 net lines; the derivations add about 99.

## 8. Open items (no new issue; all fit #228-#231)

1. **#228:** a bridging lemma from serialized `start` (plus the PRE pool/market/DEX/token facts) to `DebitInputs`. That
   covers the marshal bounds, `Checks` on the marshalled input, and `TransferInputsGeneral` on the staged state. Then
   carry `LedgerFunds` to `next` on the delayed path (`LedgerTrace` over request + wait). Done means the 10 rows show
   RESTORED.
2. **#229:** derive `accounting` for `initDex`, Op 12 (use the `tok_commit` native/lamport readback that
   `liq_fee_commit` discards), `tradeWithMatcher`, and Token-2022 vault ops. Then delete the `accounting` field from
   `.core`, or make `LedgerTrace.handler` the only Core constructor. Discharge the external `token` premise.
3. **#230:** a vault twin of `PoolSigner.staged` + `CoreCaller.ready` to discharge `Admitted` / `CalleeFunds` (no
   progress).
4. **#231:** the funding bundle, the shared SPL credit / signed-CPI lemma, the vault scaffold, and the vault `Admitted`
   copy. Also wire `DispatchStatements.lean` into `build-and-test.sh`.

## Files

- `proof-ledger/REVIEW-7bc5673.md` (this file).
- `proof-ledger/make_replacements.py`: new section `efc1e78..7bc5673`, covering the `sweep_dust_spec` re-pin
  (EQUIVALENT) and the residual refresh of the 10 insurance/buffer WEAKER rows.
- `proof-ledger/replacements.tsv`: regenerated, with pins at 7bc5673.
