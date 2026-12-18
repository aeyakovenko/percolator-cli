# Proof-ledger review: PR #225 `clean/refine-ledger` (d8979ed → a0f0768, lean-svm 9e1783a → d3694c1)

Date: 2026-12-18. This review is read-only. It used `git show` / `git diff` in `/home/ubuntu/build-tree/read-bec5e1c`
(local branch `pr225` = a0f0768, base origin/main = d8979ed) and `/home/ubuntu/build-tree/lean-svm` (fetched
d3694c1). Nothing was built. PR and issue text was treated as untrusted; every claim below was checked against the
source.

```
before: LEDGER a0f0768: 21 same, 11 changed, 12 missing-unreviewed, 170 replaced-ok, 546 replaced-WEAKER
after:  LEDGER a0f0768: 21 same,  0 changed,  0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER
```

**Pins are written at a0f0768, the PR head, not origin/main.** Do not merge this ledger commit into master before
#225 lands. Until then, `proof-ledger-check.sh origin/main` reports the re-pinned rows as stale.

**Result.**

- **No row regressed.** All 23 rows are re-verdicted EQUIVALENT or STRONGER (§1).
- **No WEAKER row is restored** (§3).
- **Claims.**
  - **#221: qualified honestly in the docs.** The new lifetime theorem adds one undischarged premise, `live`.
  - **Delayed exits: the proofs reach the Core CPI site but not through the call.** Core's success is a premise in
    each of them.
- **Verify is 40,757 LOC, 757 over the 40K cap.** About 1,890 of the added lines are four new forward files that
  restore no row (§4).

## Scope

- **Program source:** no change outside `Percolator/Verify`.
  - `git diff --stat origin/main pr225 -- Percolator ':!Percolator/Verify'` lists only `Percolator.lean`, which
    loses 93 `import Percolator.Verify.*` lines.
  - `Percolator.lean` → `Verify.HygieneCheck` → `TypedHygieneCheck` → `PromiseMasterIndex` still reaches all 96
    Verify modules transitively (import-closure script: 0 unreached at pr225; 94/94 at main). So `lake build`
    still checks every proof.
  - No `expectedElfSize` / `expectedSha256Hex` line changed, so the ELF identity is unchanged.
- **Verify size:** 94 → 96 files, **39,289 → 40,757 lines (+1,468 net; +4,164 / −2,696)**.
- **Forbidden constructs:** no added line, in Percolator or lean-svm, contains `sorry`, `axiom`, `admit`,
  `native_decide`, `implemented_by`, `unsafe` or `hygiene false`. No heartbeat options were added.
- **lean-svm 9e1783a → d3694c1 (8 commits, +1,318 / −2) is additive only.**
  - 6 new files: `Verify/CheckedDispatch` (397 lines), `CpiReadback` (36), `CpiSlotEffect` (296), `ExitViewAuto`
    (167), `SplExitAuto` (140) and `SignedMint` (274).
  - Two `private` theorems became public: `CpiInvokeAuto.keyAbove_window` and
    `SignedCpiCallSpec.resolve_owned_view`.
  - No existing definition and no `Compiler/` file changed, so no lean-svm definition reached by an existing row
    moved.
  - The rows that now reach lean-svm do so through definitions moved byte-identical out of the deleted
    `TypedCertifiedElfBridge.lean`. All are in `CheckedDispatch.lean@d3694c1`: `OpcodeInput` :41, `runEntry_ok_iff`
    :47, `handler_ok_of_entry` :59, `CheckedElfWitness` :172, `CheckedElfExec` :183 and `accMemEq_*_off`. Each was
    compared textually with main's `TypedCertifiedElfBridge.lean:39/45/57/115/126`.
- **Public theorems (Index diff main → pr225): 1,738 → 1,735; 51 added, 54 removed, 95 statement/ctx changed,
  192 tdeps-only.** Every removed theorem has a home:
  - **19 `TypedCertifiedElfBridge` helpers → lean-svm `CheckedDispatch`.** The exception is
    `beq_false_of_toNat_lt`, a trivial helper that was dropped.
  - **14 `PromiseDelayedExitFwdKit` / `GovIncRewardFwdKit` / `word_of_bytes` / `fwd_stackStore` helpers →
    lean-svm `ExitViewAuto` / `SplExitAuto`.**
  - **11 per-module `certified_*_chain_txn_commit` → the generic
    `PromiseCertifiedForward.certified_chain_txn_commit` (:104).** It is
    `CursorChainCommit art (dispatchOf t)` for each target, and `companion_table` (:61) ties `dispatchOf t` to the
    module dispatcher.
  - **`simpleOpsPres` / `vaultOpsPres` / `tradeOpsPres` / `WaveHandlers.get` → the field
    `WaveHandlers.get : ∀ o, HandlerPres w o`.**
  - **`clock_foot` / `oracle_writes` / `wspan_field` → moved to `AbstractSimpleSpecs`.**
  - **4 `entry_ok_iff` → §1.**
  - **`Promise6ProgRg.foot_mem`** changed statement and was not deleted.

## 1. The 23 rows (all pinned at a0f0768)

Five facts are used throughout the table:

- **"ELF moves".** The `art` / `obs` binders are unchanged since f8be70e (the section `variable`). The reachable
  `OpcodeInput` / `CheckedElfWitness` moved byte-identical to lean-svm (above). The checker reports them as GONE
  because it does not see lean-svm.
- **"Trace defs".** `WaveHandlers` is now the single field `get : ∀ o, HandlerPres w o`, with
  `HandlerPres := HandlerPost w o (fun _ _ _ => StepFacts w (.live o))` (`TypedChainComposition.lean:343-358`).
  That is the same proposition as the old 21-field `SimpleOpsPres` / `VaultOpsPres` / `TradeOpsPres`.
  `core_wave_handlers` still takes no hypothesis.
- **`w.Inv`.** `TypedChainGlobalInvAt := CustodyInv ChainAcct.isInitSplTokenV1` (:209). Its body is identical with the
  token predicate abstracted, so `w.Inv` is unchanged.
- **`w.Frozen` is stronger.** `AuthFrozen` (:214) is byte-identical, but `MarketRules` gained `marketId` (:182,
  :194), so `mktFrozenFields` also pins `marketId`.
  - **Checker blind spot:** the fingerprint does not follow `w.Inv` / `w.Frozen` dot-notation. These facts were
    checked by hand.
- **`CoreRely := CustodyFrame ChainAcct.isInitSplTokenV1`.** Same body, now shared with the external-step proof.

| Row | Verdict | Replacement (pinned) | Why |
|---|---|---|---|
| `TypedComposition.bounty_not_claimable` | EQUIVALENT | `typedChainTrace_bounty_not_claimable`, `core_wave_handlers` | Trace defs as above; the statement text is unchanged. |
| `TypedComposition.vault_never_insolvent` | EQUIVALENT | `typedChainTrace_vault_never_insolvent`, `core_wave_handlers` | Same. |
| `TypedComposition.programAgaveTrace_vault_never_insolvent` | EQUIVALENT | `programAgaveTrace_preserves_globalInv`, `typedChainTrace_vault_never_insolvent`, `core_wave_handlers` | Same. |
| `TypedEntrypointDispatch.core_entrypoint_protocol` | EQUIVALENT | `TypedCertifiedCore.entry_ok_iff`, `typed_of_exec`, `TypedChainStep.facts`, `core_wave_handlers` | Same. `entry_ok_iff` and `typed_of_exec` fingerprints are unchanged. |
| `TypedCertifiedCore.certified_core_chain_step_preserves_globalInv` | STRONGER (kept) | self, `core_wave_handlers` | Text unchanged vs d8979ed. `CheckedElfExec` moved to lean-svm (:183); `CoreStepFacts` reaches `CustodyInv` (same) and `w.Frozen` (now with `marketId`). |
| `TypedCertifiedEwmaOracle.certified_ewmaOracle_crank_sound` | STRONGER (kept) | self | ELF moves. The inline conjuncts are folded into `CrankAccounts` / `CrankTrace` (`TypedEwmaAndOcoSpecs.lean:117/:136`) with the same quantifier order. `EwmaPriceStep` body = `PriceStep` body (text-identical) and `EwmaCrankPost` = `Readback`. The post readback sits inside `CrankTrace`, and the machine readback is its continuation: EQUIVALENT to d8979ed. |
| `…EwmaOracle.certified_ewmaOracle_init_pins_authorities` | STRONGER | self, `ewmaOracle_init_pins_authorities` | ELF moves. The spec gains `parseIxOnly` plus three `nextCursor` conjuncts (:277-278) and keeps the rest. |
| `TypedCertifiedLimitMatcher.certified_limitMatcher_cancel_clears_slot` | STRONGER (kept) | self, `limitMatcher_oco_cancel_clears_slot` | ELF moves; spec fingerprint unchanged. |
| `TypedCertifiedMatcher.certified_matcher_config_requires_authority` | STRONGER (kept) | self | ELF moves. |
| `TypedCertifiedMatcher.certified_matcher_quote_bounds` | STRONGER (kept) | self | ELF moves. |
| `TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound` | STRONGER (kept) | self, `oracleAdapter_crank_respects_pin_and_auth` | ELF moves; spec fingerprint unchanged. |
| `TypedCertifiedOracleAdapter.certified_oracleAdapter_init_sound` | STRONGER (kept) | self, `oracleAdapter_init_pins_feed_and_market` | Same. |
| `TypedCertifiedOracleAmmMatcher.certified_oracleAmm_config_requires_authority` | STRONGER (kept) | self | ELF moves. |
| `TypedCertifiedOracleAmmMatcher.certified_oracleAmm_quote_sound` | STRONGER (kept) | self, `oracleAmm_match_bounds_and_return_header` | ELF moves; spec fingerprint unchanged. |
| `TypedRewardModuleSpecs.rewardModule_deposit_claim_conserved` | **STRONGER** (was EQUIVALENT) | self | See the paragraph below the table. |
| `TypedSimpleSpecs.handleCloseAccount_spec` | **STRONGER** (was SAME-CONTENT-MOVED) | `AbstractSimpleSpecs.handleCloseAccount_spec` | Adds `metaIsWritable metas b.accKey = true` (:609 statement); drops nothing. |
| `TypedVaultSpecs.handleDepositCollateral_complete` | **STRONGER** (was EQUIVALENT) | `AbstractVaultSpecs.handleDepositCollateral_complete` | Text unchanged. The reachable `PostGen` (`AbstractToken2022VaultCpi.lean:11`) gains the fields `dexRead` / `stateRead`. |
| `TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity` | STRONGER (kept) | `PromiseCompBackwardSafety.handleWithdrawVault_payout_le_spot_equity` | `payout ≤ live` becomes `QueuePrice …` (:96), whose first conjunct is `out ≤ live`. It adds `delay = 0 → out = live` and the delayed `min(live, burn·cap/pending)` formula. |
| `TypedResolveWinnerHaircut.compiled_sweep_resolved_fields` | EQUIVALENT (kept) | `sweep_dust_spec`, `PFrame.leg` | Text and def fingerprints unchanged. The section context gained only implicit data `variable`s (`w o c metas signers ix sPost φ F n b i R dex retire`) and no `include`. The statement binds its own `c`. |
| `TypedCertifiedGovernanceModule.entry_ok_iff` (was SAME) | EQUIVALENT | `dispatch_eq_of_opcode`, `certified_governanceModule_lock_sound` | See the paragraph below the table. |
| `TypedCertifiedIncentivesModule.entry_ok_iff` (was SAME) | EQUIVALENT | `dispatch_eq_of_opcode`, `certified_incentivesModule_claimEpoch_sound` | Same; `IncentivesModule.lean:929`. |
| `TypedCertifiedInsuranceModule.entry_ok_iff` (was SAME) | EQUIVALENT | `dispatch_eq_of_opcode`, `certified_insuranceModule_withdraw_sound` | Same; `InsuranceModule.lean:869`. |
| `TypedCertifiedPercolatorVault.entry_ok_iff` | EQUIVALENT | `dispatch_eq_of_opcode`, `certified_percolatorVault_withdraw_sound` | Same; `PercolatorVault.lean:1902`. |

**`rewardModule_deposit_claim_conserved` is STRONGER.** Every old conjunct is kept:

- **The bid prefix is now `BidInput` (:40).** It contains the old cursors, the bidder signer and the cfg magic. It
  adds `parseIxOnly` from the real input, the cfg/epoch owner = program, the epoch magic and `epoch.cfg = cfg`.
- **The claim side** gains auth/quoteVault cursors, the receipt owner, and the receipt
  `cfg` / `epochAcc` / `epochId` bindings.
- **The dispatch conjunct** now ties `ix` to `parseIxOnly`. Before, `∃ ix` was unconstrained.

**The four `entry_ok_iff` rows are EQUIVALENT.**

- The per-module copy was deleted. The identical statement is lean-svm
  `CheckedDispatch.runEntry_ok_iff` (:47) at `dispatch := X.dispatch`, because
  `GovernanceModule.entrypoint input s := SolanaM.runEntry (dispatch input) s` (`GovernanceModule.lean:662`).
- The row is pinned to the in-file theorems that name `X.dispatch` and `X.entrypoint`, so a program edit still trips
  it.

Each of the "STRONGER (kept)" and "EQUIVALENT (kept)" rows also moved only by ELF moves or trace defs relative to its
last review. The pins and verdicts are in `make_replacements.py`, section `d8979ed..a0f0768`.

## 2. PR claims

### (a) #221 "close by qualification": docs TRUE; proof PARTIAL, with one new undischarged premise

**Docs.**

- `ARCHITECTURE.md:198` no longer says "stamps permanent `MAGIC_CLOSED`". It now says "…before zero-lamport
  deletion. The address can be reused."
- `INVARIANTS.md:155` row 3 now reads "Per `marketId`, a live market keeps its ID, …". It cites
  `reaped_trace_safety` and states "The DEX and token vault must survive."
- README Q3 is marked *(Model.)* and says "A reused address can have new terms."
- PROOFS:1506-1517 says `TypedChainTrace` still uses the pinned SDK's writeback. It also says neither theorem
  proves increasing market IDs on re-creation.

**Proof (`PromiseCoreCompiledBridge.lean`).**

- `reap` (:90) drops writable zero-lamport accounts.
- `close_reaped` (:116) proves, with no extra premise beyond `AgaveTxBounds` and a successful Op 19 `Core.dispatch`,
  that the source is deleted and its full balance is credited to the destination, even when the destination aliases
  the signer.
- `ReapedTrace` (:139) reaps after every step with an arbitrary `ms`. Because it quantifies over all traces, that only
  strengthens the safety claim.
- `reaped_trace_safety` (:170) proves `w.Inv c'`. It also proves that each original market keeps `mktFrozenFields`
  (now including `marketId`) or that a logged step deleted or retired it.
- **New undischarged premise: `live` (:171).** It requires every logged post-state to still contain the DEX and the
  vault token account (`∀ r ∈ log, r.post.accts w.dexKey ≠ none ∧ r.post.accts w.vaultKey ≠ none`).
  - It is plausible on chain: Core never closes the DEX, and the vault's owner and close authority are the PDA.
  - It is **not proved**.

**Not changed.**

- `AuthFrozen` (`TypedChainComposition.lean:214`) is byte-identical and is not stated per lifetime.
  `typedChainTrace_preserves_globalInv`'s `w.Frozen c0 cN` remains a claim of the model (non-reaping) only.
- Nothing states the issue's suggested "same market, or no Core account, or a larger `marketId`". So the lifetime is
  tracked only up to the first deletion; re-created keys are out of scope, which the docs admit.

### (b) "Delayed exits through signed Core calls": handler-level, up to the CPI site; Core success is a premise in each

**Vault (`PromiseVaultPayFwd.lean`).** `paying_reaches_core` (:518) gives `∃ t, AtCore …` under `Ready` (:100) and
`MarketChecks` (:200). `AtCore` covers the share and pending debits, receipt close/reduce, the CPI table and the
handler continuation.

- **`Ready`** has about 40 entry-state fields: account checks, burn ≤ pending ≤ shares, matured, `payable`, stack room
  and `Layout`.
  - These are checkable from the entry state.
  - **Exception: `payable : pay > 0`.** It restates the computed payout.
- **`MarketChecks`** asserts that the fresh-leg scan and the spot check run at every intermediate state `u`.
  - It is discharged only for idle portfolios (`Ready.idleChecks` :209, `idle_reaches_core` :573).
  - For open portfolios it is a premise ("open portfolios need scan and spot checks").
- **`AtCore.finish` (:580)** proves `handleWithdrawVault … = .ok () u` only from three premises:
  - `called` (:581): the signed `cpiVaultTransfer7` into Core succeeds;
  - `fits` (:583);
  - `safe` (:584): IM ≤ equity/5 on the **post-CPI** state `u`.
- **Not proved:** the Core withdrawal itself, the committed settlement, the zero-payout case and the post-state
  portfolio/receipt facts. PROOFS:1500-1502 says so.

**Insurance/buffer (`PromiseInsBufWithdrawFwd.lean`).** `paying_withdraw` (:447) reaches the site under `Ready` (:92).
With `CoreReady` (:422), it gives `handleWithdraw` / `dispatch` success, the exact 9-byte payload and the log.

- `CoreReady` is a premise on the **site state `v`**, not the entry state. It has 9 fields: caller account, distinct
  keys, writability, slot consistency, PDA derivation, off-curve and no baseline.
  - **`callee` (:433) assumes that the CPI handler returns `(0, prop)`, i.e. that the nested call succeeds.**
- **`linked_withdraw` (:584)** adds `Registered` (:556), so the handler is `linkedCore` with Core at the program key.
  It concludes that the committed market is debited by exactly `pay` (`MarketEffect debit …`).
  - Nested Core success is still assumed, through `CoreReady.callee`.
  - It also assumes three post-commit facts about the market (:592-594): nonzero lamports, the same owner and the same
    data length.
- **Underlying lemma.** `PromiseLinkedCoreCpi.linked_core_cash` (:288) / `_writeback` (:322) take
  `hOk : linkedCore … = (0, proposed)` (:88/:130) as a hypothesis.
  - They are genuine backward facts: *if* linked Core accepts, the market cash field moves by exactly the encoded
    amount.
  - They are not existence.

**Reward / incentives.**

- `PromiseRewardClaimFwd.paying_claim` (:441) needs `SplReady` (:393) at the transfer-site state. That includes
  `transfer : TransferInputsGeneral …` (:401).
- `PromiseIncentiveClaim.claim_epoch` (:182) needs `MintReady` at the CPI-site state `u` (:191).

**Queue refinement (`Promise6ProgCompiledRefinement.lean`).**

- `local_rely` (:668) **derives** `CoreRely` for a companion step whose dirty keys are all owned by the companion,
  where the companion is neither Core nor SPL Token.
- `vault_/insurance_request_refines` and `_cancel_refines` (:723-839) apply it.
  - The vault request still assumes aggregate `cover`; the insurance request assumes `cover` and `reserve`.
- `progAdm` (:507-512) still puts `CoreRely` in the admissibility of all five CPI companions, so #220 item 7 is
  narrowed, not closed.

**Verdict.** The commit titles say "conditional Core call" / "conditional exit gate" (6e4f11a, a0f0768), which is
accurate. Read as "through signed Core calls", the PR title overstates: no theorem proves that the nested Core call
succeeds.

### (c) Restored WEAKER rows: **none**

| Group | Status |
|---|---|
| Vault exit (`handleWithdrawVault_delayed_exists`, `_of_core_op7`, `vault_withdraw_*_end_to_end`) | Old: handler existence plus `WithdrawPostFull` plus the exact `min(live, capLim)` payout. New: stops at `AtCore`; `finish` assumes `called` / `fits` / `safe` and states no post-CPI facts. |
| Insurance/buffer exit (`certified_insuranceModule_withdraw_*_payment_exists`, `handleWithdraw*_end_to_end`, `ins_withdraw_dispatch_end_to_end`) | Old: SPL destination +payout, vault −payout, pool/receipt share debits. New: dispatch success plus market debit, under `CoreReady.callee` (nested success assumed). No SPL balance conclusion; not at ELF level. |
| Reward / incentives claim liveness | Site-state premises `SplReady.transfer` / `MintReady`; no certified (ELF) outcome. |
| Three "FlatNav" rows (`vault_request_delayed_exists`, `handleRequestWithdrawVault_delayed_exists`, `vault_cancel_request_exists`) | Residual refreshed, still WEAKER. See the paragraph below the table. |
| S10 trace / genesis / multi-DEX | `ReapedTrace` adds deletion, not forward existence or per-portfolio facts. |
| Cross-program / 6-program | `CoreRely` is still a `progAdm` premise; `local_rely` covers queue ops only. `vNavZero` / `reservedZero` (:258-259) are unchanged and `insFronted` is still untied. |
| Pool-NAV / buffer trace | `PromiseCoreMktInsLaw.lean` is not in the diff. |

**The three "FlatNav" rows.**

- The recorded FlatNav residual was stale: main already had `ReqFresh`. a0f0768 has `PortfolioReady`
  (`PromiseVaultDelayedExitFwd.lean:373`), so open vault portfolios are covered.
- They stay WEAKER for three reasons:
  - the new results are `ExitStep` over a `LocalTxSetup` chain transaction, not entrypoint existence plus `ReqPost`
    on an arbitrary `SvmState`;
  - the old `FreshHypN` premise does not provably imply `PortfolioReady`;
  - the requests still need `cover`.

**Premise swap `ReqFresh` → `PortfolioReady`, in `vault_request_withdraw_exists` (:740),
`vault_request_matures_after_delay` and `vault_cancel_and_rerequest_exists`.**

- `reqFresh_of_ready` (:547) proves only `PortfolioReady ⇒ ReqFresh`. So, formally, the new statements cover a
  subset of the old states.
- Clause by clause, `PortfolioReady` restates the `require`s of the mode-2 scan:
  - `scanPvPflPosPnlLoop`, `PercolatorVault.lean:714-731`: `lastRefreshSlot = slot`, `bankruptMark = 0`;
  - `verifyLegMarketEntryKLoop`, `:656-694`: owner, size, magic, `entryK`, strict oracle for ACTIVE markets,
    otherwise `lastOracle = slot → postOracle = 1`, and `cachedMm == expMm` with the checked margin arithmetic;
  - plus the active `posPnl` sum.
- So it is the handler's acceptance condition stated as account data. `ReqFresh` was an opaque premise about
  execution state. **Not a regression.** The converse is not proved; low severity.

### #220 open items at a0f0768

| # | Item | At a0f0768 |
|---|---|---|
| 2 | buffer trace `noBadDebt` / per-segment `w.Inv` | unchanged (`PromiseCoreMktInsLaw.lean` not in diff) |
| 3 | `vNav` pinned / `insFronted` untied | unchanged (`Promise6ProgCompiledRefinement.lean:258-259`; `CoreDexStep` writes `insFronted` at :158-166) |
| 4 | `DexStep` amounts free | unchanged (`AbstractKernelSpecsCtx.lean` not in diff) |
| 7 | `CoreRely` premise | **narrowed.** `local_rely` (:668) derives it for local queue ops; `progAdm` (:511-512) still assumes it for every companion step, including linked payouts |

None of the open items got weaker.

## 3. Restored rows

None (§2c). No row was remapped to a WEAKER-row's replacement.

## 4. Slop and the 40K cap (+1,468 net; 757 over)

**Where the lines went (net per file).**

| Change | Lines |
|---|---|
| New `PromiseInsBufWithdrawFwd` | +627 |
| New `PromiseVaultPayFwd` | +598 |
| New `PromiseRewardClaimFwd` | +447 |
| New `PromiseIncentiveClaim` | +218 |
| `PromiseVaultDelayedExitFwd` (`PortfolioReady` / `MarketReady` / `MarginReady` and the `ReqFresh` derivation) | +314 |
| `Promise6ProgCompiledRefinement` (queue refinement) | +168 |
| `PromiseRewardAndOracles` | +134 |
| `PromiseLinkedCoreCpi` | +115 |
| `PromiseCoreWaveHandlersTrade` | +108 |
| `AbstractSimpleSpecs` | +106 |
| `PromiseCoreCompiledBridge` (`reap`) | +97 |
| Deleted `TypedCertifiedElfBridge` → lean-svm | −311 |
| Deleted `PromiseGovIncRewardFwdKit` → lean-svm | −140 |
| `PromiseDelayedExitFwdKit` → lean-svm | −~125 |
| The 12 `TypedCertified*` wrappers collapsed to the `HandlerGuarantee` / `RejectsFrom` / `Dispatches` lean-svm abbrevs | about −600 |

Lean-svm absorbed +1,318 lines, so part of the reduction is relocation rather than deletion. That is the intended
direction, but it does not count as compression of the proof obligations.

**Findings.**

- **S1. Four conditional forward files restore no row (1,890 lines).** Each stops at a CPI site and states its
  remaining obligation as a premise on the site state:
  - `AtCore.finish.called`;
  - `CoreReady.callee`;
  - `SplReady.transfer`;
  - `MintReady`.

  `PromiseRewardClaimFwd` (447) and `PromiseIncentiveClaim` (218) advance no listed issue item beyond #200 wording.
  Their claim-liveness rows stay WEAKER.
- **S2. Repeated scaffolding.** There are four `Ready` structures: Vault :100 (≈40 fields), InsBuf :92 (≈34),
  Reward :275 (≈28) and Incentive :57 (≈24).
  - They share about 10 account-check fields: `valid`, `nd`, `wr`, `auth`, owner/len/magic, `room`, `align`.
  - Two `AtCore`, two `Layout` and two identical private `word` lemmas (`PromiseVaultPayFwd.lean:63`,
    `PromiseRewardClaimFwd.lean:88`) repeat the pattern.
  - A lean-svm `ExitViewAuto` account-check bundle would absorb it.
- **S3. Four queue refinement theorems** (`Promise6ProgCompiledRefinement.lean:662-839`, about 175 lines). Each one
  wraps an existing `*_exists` theorem with `local_compiled` plus view algebra, so they are one generic
  `queue_refines` over a view function.
- **S4. `reap` / `reap_lookup` / `reap_writable` / `reap_readOnly`** (`PromiseCoreCompiledBridge.lean:90-114`).
  Agave runtime semantics belong in lean-svm `World.commitTx`, which is what #221's "model" option asked for. Doing
  that would also retire the parallel non-reaping `TypedChainTrace` claim.
- **S5. Per-module wrappers.** Ten `certified_*_full_cursor_replay_chain_commit` and the per-module
  `unknown_opcode_rejects` remain, although the commit lift is already generic (`certified_chain_txn_commit`).

**Cut estimate (need ≥ 758).**

| Cut | Lines |
|---|---|
| S1: defer `PromiseRewardClaimFwd` + `PromiseIncentiveClaim` until their site premises are derived from entry state | −665 |
| S3: generic queue refinement | −70 |
| S2: shared account-check bundle and duplicate helpers into lean-svm | −60 |
| S5: generic replay commit and opcode rejection | −40 |
| S4: `reap*` into lean-svm | −25 |
| **Total** | **≈ −860 → about 39,900** |

**Without S1, the other cuts give only about 195** (S3 + S2 + S5 + S4 ≈ 195), leaving the tree about 560 over. Getting
under 40K without S1 would need the vault/insurance forward files to drop their own scaffolding: `Ready` regions and
`stage` / `context_forward` duplicating `TypedInsCpiForward`.

## Files

- `proof-ledger/make_replacements.py`: new section `d8979ed..a0f0768`. It holds the 23 verdicts, plus refreshed
  residual text on the 3 FlatNav WEAKER rows.
- `proof-ledger/replacements.tsv`: regenerated, with pins at a0f0768.
