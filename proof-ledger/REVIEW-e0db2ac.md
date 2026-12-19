# Proof-ledger review: accb07b → e0db2ac (lean-svm 5b2e20c, unchanged)

This review covers one upstream commit:

- **e0db2ac** "Discharge Core DebitInputs from pre-state CoreLedger on insurance/buffer withdraw (#228, #232)".
  - It changes proofs and docs only.
    - `PromiseInsBufWithdrawFwd.lean`: +470 / −48 (net +422).
    - `PromiseVaultPayFwd.lean`: −2, adopting `AccountImage.of_input`.
    - PROOFS / INVARIANTS / README anchors.
  - `git diff accb07b e0db2ac -- Percolator/ ':!Percolator/Verify'` is empty.
  - `lake-manifest.json` is unchanged, so lean-svm stays pinned at **5b2e20c**. There is no lean-svm pin diff.
  - No `TypedCertified*` file is in the diff.

```
LEDGER accb07b:  21 same, 0 changed, 0 missing-unreviewed, 196 replaced-ok, 543 replaced-WEAKER   (REVIEW-accb07b)
LEDGER e0db2ac:  21 same, 0 changed, 0 missing-unreviewed, 196 replaced-ok, 543 replaced-WEAKER   (before = after; 0 restored, 0 weakened)
```

Date: 2026-12-19. This review is read-only:
- `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c` and `/home/ubuntu/build-tree/read-lean-svm`;
- `gh issue view 228`;
- the ledger indexer.

Nothing was built. No Lean was compiled.

Abbreviations:
- `IBW` = `Percolator/Verify/PromiseInsBufWithdrawFwd.lean` at e0db2ac.
- `IM` = `Percolator/InsuranceModule.lean`.
- `CCD` = `TypedCoreCpiDischarge.lean` at 1fe22d9.
- `CCA` = lean-svm `LeanSVM/Verify/ConstructiveChainAuto.lean` at 5b2e20c.

## Result

**#228: the premise half is done for the single-step withdraw. #228 is not closable yet.**

- **Single step.** `linked_withdraw_of_ledger` (IBW:1217) depends only on the entry state, the pre-transaction `Chain`
  and configuration.
  - The premises are `Ready` / `tag` / `nd` on the serialized entry state, plus `LedgerFunds c`, `CallKeys`, a new
    pre-state bundle `CoreLedger` (IBW:837) and `Registered`.
  - `DebitInputs`, `PoolSigner`, the 23 `Checks` fields, the vault PDA facts and the marshal bounds are all
    **derived**.
- **Delayed path.** `delayed_settlement_of_ledger` (IBW:1319) still takes `LedgerFunds` / `CallKeys` / `CoreLedger` /
  `Entry` / the quote on the post-wait chain `next`.
- **The 10 insurance/buffer exit rows are NOT restored.** The single-step premises are all PRE/CFG. The rows are
  declined on scope and conclusion grounds, which the user may overrule (§3):
  - `delay > 0` only;
  - `pay > 0` only;
  - no vault SPL debit;
  - the share burns are derivable through backward specs but are not packaged.
- **These blockers predate e0db2ac.** `Entry.queued` / `Ready.payable` and the same `Payment` conclusion were already
  present at accb07b (IBW_old:115, :130). No earlier residual and no #228 ask listed them, so they are **new asks**.
  The issue's stated bridging-lemma ask is met, in sibling form.
- **The old surface is unchanged.** `linked_withdraw` / `delayed_settlement` still take `DebitInputs` + `PoolSigner`,
  and the new `_of_ledger` theorems sit beside them.

## 1. #228 asks vs e0db2ac

| #228 ask (body + comments) | Status at e0db2ac |
|---|---|
| Body: `Ready ∧ LedgerFunds ∧ CallKeys ∧ Registered → DebitInputs ∧ CoreCaller` | **Done, but it needs a fifth input, `CoreLedger`.** `CoreLedger.poolSigner` (IBW:871) → `PoolSigner.staged` (IBW:723) gives `CoreCaller`. `CoreLedger.coreReady` (IBW:1031) gives `CoreReady` (nested Core success) through `debit_of_forwarded` (IBW:912), `withdraw_forwarded` (IBW:803, so it now has a caller), lean-svm `CalleeEntry.of_marshal` / `Forwarded.image` / `CalleeEntry.transfer` / `marshal_packet`. All of these exist at 5b2e20c: CalleeEntry.lean:21, CalleeForward.lean:22, CalleeTransfer.lean:20, CalleePacket.lean:6. |
| Body: restate `linked_withdraw` / `delayed_settlement` through it | **Not as stated.** Both are unchanged (IBW:1205, :1297) and still conclude `Settlement` (IBW:1136), which takes `PoolSigner → DebitInputs →`. New **siblings** `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger` conclude `LedgerPayment` (IBW:1122). |
| Body: "Done means the ledger shows the 10 rows RESTORED" | **Not met** (§3). |
| Comment 2: `DebitInputs.accounts` (23 `Checks` + PDA `derived`/`curve`) mid-run | **Discharged** in the `_of_ledger` path. Each `Checks` field is proved on the marshalled callee input `t` from `CoreLedger` + `Ready` + forwarding (IBW:997-1030). |
| Comments 2/3: delayed path, `LedgerFunds` / `PoolSigner` / `DebitInputs` on `next` | **Partly.** `PoolSigner` and `DebitInputs` are gone from the `_of_ledger` statement. `LedgerFunds next`, `CallKeys` (over `next`), `CoreLedger` (over `next.accts`), `Entry` and the quote are still on the post-wait state, and nothing derives them from the request-time `c` plus `Inv`. |

## 2. Premise table of the final theorems

### 2a. `linked_withdraw_of_ledger` (IBW:1217) → `LedgerPayment` (IBW:1122)

Here `start = serializeTxWithLinkedCpi c ms sg ix progId runtime linked`, which is the entry state of the
pre-transaction chain `c`. `b : TxSlotBundle c …`, so `b.acct j` / `b.key j` are accounts of `c`.

| Premise | Where | Class |
|---|---|---|
| `h : Ready start …` | IBW:150 (`Entry` IBW:122 + `enough`/`covered`/`mature`/`payable`/`floor`) | PRE (entry-checkable) |
| `tag : opcode byte = 2` | IBW:1219 | PRE (instruction) |
| `nd : b.nonDup mk` | IBW:1220 | PRE (tx shape) |
| `LedgerFunds c` | lean-svm AccountFunding.lean:15 (live lamports ≠ 0; native `amount < lamports`) | PRE, Agave-true (accepted rule, b238c4d) |
| `CallKeys b` | IBW:703 (7 forwarded keys exist in `c`) | PRE |
| `CoreLedger b stack linked amount` | IBW:837 (fields in §2c) | PRE, **assumed bundle** |
| `Registered (b.key 9) reg fb caller stack` | IBW:617 | CFG |
| Dest credit only: `Core ∈ linked`, `b.nonDup dest` | IBW:1130 | CFG / PRE |

**There is no MID premise.** `Settlement` / `DebitInputs` / `PoolSigner` / `FundedSite` / `CoreReady` are no
longer in this statement:
- `FundedSite` comes from `fundedSite_of_ledger` (IBW:773);
- `CoreReady` comes from `CoreLedger.coreReady`;
- `CoreCaller` comes from `CoreLedger.poolSigner` + `PoolSigner.staged`.

### 2b. `delayed_settlement_of_ledger` (IBW:1319)

| Premise | Class |
|---|---|
| `S : LocalTxSetup c req who request progId`, `signed`, `auth`, `funded : Funded c req`, `R : RequestReady …`, `idle` | PRE on request-time `c` (unchanged from `delayed_settlement`) |
| Per bundle `b : TxSlotBundle next …`: `Entry st`, tag, `b.key rec = receipt`, nonDup rec/mk, `burn ≤ ixReq`, `quote > 0`, `minimum ≤ quote` | **post-wait** `st = serialize next` |
| Inside `LedgerPayment`: `LedgerFunds next`, `CallKeys b`, `CoreLedger b …` (accounts of `next`), `Registered` | **post-wait** `next = advanceSlot (commitTx c req who t) unlock` |

- `next` is determined by `c` and the request commit. No interleaving is modelled, so these premises are
  frame-derivable from `c` in principle.
- No such derivation is proved. In particular, `LedgerFunds next` from `LedgerFunds c` is not derived on this path,
  although lean-svm has commit-funding lemmas.
- This is the #228 comment-2/3 item that is still open.

### 2c. `CoreLedger` (IBW:837-869): is it PRE or assumed?

- **It is a PRE-state fact.** Every field is about `b.acct` / `b.key` (the pre-transaction `Chain`), `stack` or
  `linked`. It mentions no `SvmState`, `SolanaM` or callee state.
- **It is assumed.** No theorem produces it:
  - `git grep CoreLedger` finds only IBW and the docs;
  - nothing derives it from `Inv` or a funded ledger trace;
  - PROOFS.md:1109 says "A concrete linked withdrawal witness remains open".
- **It is not new slop against the baseline.** It is the chain-account form of the 1fe22d9 `CorePoolCpiPremises`
  (CCD:2655), which `EndToEndPoolHyps.coreCpi` (CCD:4203) assumed on the pre-state `s`. It matches that bundle field
  for field (see the last column below).

| Field (IBW line) | Content | Class | 1fe22d9 counterpart |
|---|---|---|---|
| `noReentry` :838 | Core key ∉ `stack` | CFG | (new; old had no stack model) |
| `directToken` :839 | SPL Token not in `linked` | CFG | (new) |
| `tokenProg` :840 | slot 8 = classic SPL Token | PRE, user-chosen | `tokId` |
| `poolMax` / `tokenMax` :841-842 | data ≤ MAX_ACCOUNT_DATA_LEN | PRE, Agave-true | `lens` |
| `poolPda` / `poolCurve` :843 / :848 | pool PDA from its own seeds; off-curve | PRE, program-produced (InitPool), **not checked whether Inv implies it** | `EndToEndPoolHyps.poolPda` / `poolOffCurve` |
| `poolNonzero` :849 | pool key ≠ 0 | PRE | `authNZ` + `authEq` |
| `dexOwner` / `dexNonExec` / `dexSize` / `dexMagic` :850-853 | DEX owned by Core, layout | PRE, protocol, **not checked whether Inv implies it** | `dexOwn` / `dexLen` / `dexMagic` |
| `dexMint` / `dexVault` :854-855 | DEX quoteMint = slot 6, vaultPda = slot 7 | PRE, user-chosen accounts must match | `dexMint` / `dexVault` |
| `dexTotal` :856 | `amount ≤ dex.totalInsurance` (or `totalBuffer`) | PRE, **solvency, assumed; not checked whether Inv implies it** | `totGe` |
| `dexBalance` :858 | `amount ≤ dex.vaultBalance` | PRE, **solvency, assumed** | `vBalGe` |
| `mktNonExec` / `mktSize` / `mktDex` :859-861 | market layout, market.dex = slot 3 | PRE, protocol, **not checked whether Inv implies it** | `mktLen` / `mktDex` |
| `authority` :862 | market.insuranceAuth (or bufferAuth) = pool key | PRE, **CFG of the market** (bufferAuth = pool PDA, round 9+) | `authEq` |
| `transfer : SplTransferFacts` :865 (CCA:1242, 20 fields) | vault/mint/dest owner, size, init, mint, non-native, vault authority, no matching delegate, `debit: amount ≤ vault.amount`, `credit: no overflow`, non-exec | PRE: dest fields user-checkable; vault fields protocol; `debit` = **solvency, assumed** | `vaultSz`…`credit` (one-to-one) |
| `vaultPda` / `vaultCurve` :867-869 | DEX vault PDA from Core id | PRE, protocol, **not checked whether Inv implies it** | `pda` / `offCurve` |

**Net.** The relocation is honest: what was an assumed pre-state bundle at 1fe22d9 is an assumed pre-state bundle here.
It does not move a mid-run obligation into a premise.

The fields that `Inv` should give but which are still assumed:
- `dexTotal`, `dexBalance` and `transfer.debit` (Core solvency);
- the protocol layout and PDA fields.

None of them is a user-flow gap compared with the baseline.

## 3. Why the 10 rows are not restored (1fe22d9 statement by statement)

| Row (1fe22d9) | Old premises | Old conclusion | New (`linked_withdraw_of_ledger`) covers? |
|---|---|---|---|
| `handleWithdraw{K,Insurance,Buffer,}_end_to_end` (CCD:4351/4364/4372/4380), `ins_withdraw_dispatch_end_to_end` | `EndToEndPoolHyps` on an arbitrary `s` (CCD:4141, incl. `coreCpi`), kind byte, opcode | `WdPayConcl`: `handleWithdrawK = .ok sPost`; **pool `totalShares − burn`; receipt `shares − burn`**; if `0 < wdPayNat`: payout exact, dest `+payout`, **vault `−payout`**, market cash `−payout` | Premises: yes, all PRE/CFG, and on a real serialized tx. Conclusion: dispatch ok, committed market debit by `exitAmount`, committed dest credit. **Missing: the vault debit. The share burns are not stated** (derivable, see item 3 below). |
| `handleWithdrawK_payment_exists`, `insurance_withdraw_{insurance,buffer}_payment_exists` | `WdHyps` + **MID** `X : ∀ tE, … → PayExtra` + `link` | `WdPayConcl` / `InsurancePayment` (entrypoint `= (0, t)`) | Premises are strictly better (no MID). The conclusion lacks the same conjuncts, and is `dispatch`, not `entrypoint`. |
| `certified_insuranceModule_withdraw_{insurance,buffer}_payment_exists` | the above + `StrictElfArtifact` + `CursorScratchRuntimeObligations` | `entrypoint = (0, post) ∧ CertifiedMachineOutcome ∧ InsuranceWithdrawPost` (ELF) | The same conjuncts are missing, and the result is **source-level only**: no `CheckedArtifact` / `certified_handler_forward_*` (PromiseCertifiedForward.lean:114-229) lift is applied to the insurance withdraw. |

**Scope losses common to all 10 rows:**

1. **`Entry.queued : withdrawDelaySlots > 0` (IBW:139).**
   - The old `EndToEndPoolHyps.delayed` was conditional (`delay > 0 → …`), so it covered **instant pools**.
   - IM:426 still creates delay-0 pools by default ("absent ⇒ 0"), and IM:614-640 pays them without a request.
   - No forward payment theorem covers a delay-0 pool at e0db2ac.
2. **`Ready.payable : pay > 0` (IBW:154).**
   - The old `WdPayConcl` gave success + burn at zero pay.
   - The program burns and skips the CPI when `payout = 0` (IM:719-755, `if payout > 0` at IM:737): reaped or mismatched market, #234 / #98-4.
   - At e0db2ac this is only backward (`insuranceModule_withdrawK_mismatched_marketId_zero_payout_no_cpi`,
     AbstractInsuranceSpecs.lean:1137).
   - There is no insurance twin of the vault `dust_burn` (PromiseVaultPayFwd.lean:595).
3. **Burn and vault debit.**
   - **The share burns are derivable but not packaged.** The private `withdrawalKRun` (AbstractInsuranceSpecs.lean:641),
     exposed through `compiled_withdraw_consumes_pending` / `compiled_insWithdraw_refines_gen` (:885 / :881), holds for any
     `SvmState` with stack bounds. It gives `S' = S − burn`, receipt `shares − burn` and `I' = I − payout` from
     `handleWithdrawK … = .ok () s'`.
   - Composing it with `dispatch = .ok post` (via `dispatch_eq_of_opcode` + `runOfPoolKind`) yields the old burn
     conjuncts at the SvmState level. No theorem states this composition.
   - **The vault SPL debit (`splBalance vault − payout`) is absent** from every forward statement at e0db2ac.
     `PoolWithdrawalInvocation` only describes the CPI that is issued.

The dest credit stays conditional on `Core ∈ linked` + `nonDup dest`. The old rows had `hLink` and key-`nodup` as
premises, so this is **not** a loss.

**Verdict:** all 10 rows stay **WEAKER**. They were unpinned (`new_names = -`) and are now pinned to
`linked_withdraw_of_ledger` + `delayed_settlement_of_ledger` as nearest replacements, with the residual refreshed.

## 4. What remains for #228 (suggested text for the user to post, if they choose)

- **Done (single step):** `linked_withdraw_of_ledger` (IBW:1217) takes only `Ready`/`tag`/`nd` +
  `LedgerFunds`/`CallKeys`/`CoreLedger`/`Registered`. `CoreLedger` (IBW:837) is a pre-state chain-account bundle that
  mirrors the 1fe22d9 `CorePoolCpiPremises` field for field. `DebitInputs`, the 23 `Checks`, `PoolSigner` and the
  vault PDA facts are derived (IBW:871, :912, :1031).
- **Remaining for the 10 rows (lost guarantee: an LP's exit is not proved to succeed on an instant `delay = 0` pool, or
  at zero payout, e.g. on a reaped market; the vault debit is not concluded). These are new asks; they were present
  before e0db2ac:**
  - (a) Add vault `splAmount − amount` to `LedgerPayment`, and package the burns (pool `totalShares − burn`, receipt
    `shares − burn`). The burns are derivable today from `withdrawalKRun` but are not stated.
  - (b) Cover `withdrawDelaySlots = 0` pools (drop `Entry.queued` or add the instant branch).
  - (c) Add a zero-pay forward theorem (insurance `dust_burn`).
  - (d) Lift to the ELF for the two certified rows.
- **Remaining for the delayed path:** derive `LedgerFunds next` / `CoreLedger` / `Entry` at settle time from the
  request-time `c` + the request commit frame (+ `Inv`), instead of assuming them on `next`.
- **Optional:** derive `CoreLedger`'s protocol fields (`dexOwner`/layout/PDAs, `dexTotal`/`dexBalance`/vault `debit`)
  from the Core global invariant.

## 5. ELF / pins

- **No pin changed.** No program file and no `TypedCertified*` file is in the diff, and `lake-manifest.json` is
  unchanged.
- The insurance ELF is still 27,944 B / `2e5dab47…c40b`. The other 11 pins are as in REVIEW-dae6a4c §2.
- **Inferred, not built:** a deployment at e0db2ac is byte-identical to dae6a4c / accb07b.

## 6. LOC and slop

| | accb07b | e0db2ac | Change |
|---|---|---|---|
| Verify | 42,760 | **43,180** | **+420** (IBW +422, PromiseVaultPayFwd −2) |
| Implementation | 13,144 | 13,144 | 0 |

- **Size.**
  - Verify is 3,180 over the 40K goal.
  - README still says 42,762 and 13,114. It was not updated.
- **Duplicated surface (slop).**
  - The old `Settlement` (IBW:1136), `Settlement.of_inputs` (:1142), `DebitInputs` (:628), `CoreCaller.ready` (:675),
    `linked_withdraw` (:1205) and `delayed_settlement` (:1297) are all kept.
  - Outside IBW, only doc comments reference them: PromiseInsBufDelayedExitFwd.lean:17, PromiseLinkedCoreCpi.lean:21,
    PromiseMasterIndex.lean:36.
  - The `_of_ledger` theorems are the user-facing form, so the `DebitInputs` route is now a parallel, weaker-premise
    copy of the same story. Deleting it (≈60 LOC), or restating `linked_withdraw` as `_of_ledger`, would cut size
    without losing anything.
- **`CoreLedger` is not a relocation slop bundle** (§2c). It replaces a mid-run obligation with the pre-state facts that
  the 1fe22d9 baseline already assumed.
- **Forbidden constructs.** The added lines contain no `sorry` / `axiom` / `admit` / `native_decide` /
  `implemented_by` / `extern` / `unsafe` / `partial`.

## 7. Verdict

1. **#228: not closable** as written ("done = 10 rows RESTORED"). The premise half is done for the single step: no MID
   premise is left in `linked_withdraw_of_ledger`.
   - **Row-restore blockers** (all 10 old rows are single-step statements; all predate e0db2ac and are new asks):
     - the scope excludes delay-0 pools (`Entry.queued`) and zero-pay exits (`Ready.payable`);
     - the vault SPL debit is not concluded, and the share burns are derivable but not packaged;
     - level, for 4 rows: the 2 certified rows are not lifted to the ELF, and the 2 entrypoint rows conclude
       `dispatch`, not `entrypoint`.
   - **#228-only blockers** (these do not affect the rows):
     - the delayed path still assumes `LedgerFunds` / `CoreLedger` / `Entry` on `next`;
     - `linked_withdraw` / `delayed_settlement` themselves are not restated.
2. **No user-money gap was introduced.** The program and ELF are unchanged. The missing conclusions are proof coverage
   that was lost since 1fe22d9, not new behaviour.
3. **Ledger:** 0 restored, 0 weakened. The 10 rows are re-pinned to the new theorems, with the residual refreshed.

## Files

- `proof-ledger/REVIEW-e0db2ac.md` (this file).
- `proof-ledger/make_replacements.py`: new section `accb07b..e0db2ac`, covering the 10 insurance/buffer rows:
  - new_names are now `PromiseInsBufWithdrawFwd.{linked_withdraw_of_ledger, delayed_settlement_of_ledger}`;
  - the verdict stays WEAKER;
  - the residual is refreshed.
- `proof-ledger/replacements.tsv`: regenerated at e0db2ac. Diffed against the accb07b file: only those 10 rows' new_names
  changed, and the checker totals are unchanged.
