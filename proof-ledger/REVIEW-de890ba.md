# Proof-ledger review: 2a0b1bc → de890ba (lean-svm 8a5c936 → c65f8d4)

- **de890ba** "Derive six-program custody and ledger preservation from contract outcomes" (parent 2a0b1bc). The commit
  says it "Advances #232, #229 and #176".
- **lean-svm 8a5c936 → c65f8d4**, one commit: c65f8d4 "Prove foreign account custody and native backing for handler
  contracts".

```
LEDGER 2a0b1bc: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (REVIEW-2a0b1bc)
LEDGER de890ba: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (before: no stale pin)
LEDGER de890ba: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (after this review)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`. Nothing was built.

Abbreviations:

| Short | File |
|---|---|
| `P6R` | `Percolator/Verify/Promise6ProgCompiledRefinement.lean` |
| `RG` | `Percolator/Verify/Promise6ProgRg.lean` |
| `CCB` | `Percolator/Verify/PromiseCoreCompiledBridge.lean` |
| `HC` / `HL` | lean-svm `LeanSVM/Verify/HandlerContract.lean` / `HandlerLedger.lean` (new) |
| `AF` | lean-svm `LeanSVM/Verify/AccountFunding.lean` |

**Result.**

- **(1) Bridge: yes, at step level; generic lemma, one instance.**
  - `contract_rely` (P6R:802) and `contract_step` (P6R:818) are generic in the contract `a`. Any `HandlerContract`
    `Outcome` (committed *or* rejected) whose call tree is `Foreign` to Core and to SPL Token gives
    `CompiledPercolator6Step w p c next ∧ LedgerFunds next` from `LedgerFunds c`.
  - It is instantiated **once**: `cancel_step` (P6R:833), insurance CancelWithdraw.
  - **Op 14 is not eligible.** `contract_step` builds the `.companion` constructor (needs `p.cpiBearing = true`). Core
    steps go through `.core` (RG:188), which takes `AgaveTxBounds` / `CpiPolicyAgave` / `TxVaultScope`, and no lemma maps
    `windDown_refines` there.
  - **Every money-moving companion handler is out of scope.** `Foreign` (HC:104-107) is `pid ≠ owner` at the leaves and
    recurses through `seq` and into `invoke` children. A contract that CPIs into Core or SPL Token is not `Foreign` to
    them. Those are the handlers that CPI into Core or SPL Token (the deposit and payout paths); they are #220 Stage 2.
    Native lamport `transfer` leaves and read-only Core metas are allowed, so request-style handlers (which read Core
    records but do not call Core) are missing only because they are not contract-built yet.
- **(2) Premises of `cancel_step`:** see §2. `CoreRely` is removed as a premise for this one step shape. It is not removed
  from the trace: `CompiledPercolator6Step.companion` (RG:205) still takes `rely`. `LedgerFunds c` is a pre-state premise
  for one step but a MID premise in any interleaved trace, because nothing threads it through companion steps.
- **(3) Ledger: no row restored or remapped.** No pin moved; 8 residuals refreshed (§3).
- **(4) `Validates` is still per-handler.** DX / RWD are untouched; lean-svm adds no generic `Validates`.
- **(5) Verify 42,374 → 42,419 (+45)** in 101 files, all in P6R. Now 2,419 over the 40K goal. lean-svm: +134 / −8 in HC,
  HL and `Verify.lean`; `CheckedDispatch`, `CertifiedAdmissibility`, `World`, `Compiler/*` and `HandlerCertified` are
  untouched.
- **No forbidden construct and no new distinct issue.** The follow-ups fit #220 Stage 2, #229 and #232 ask 4 (§6).

## 1. What changed

**Verify** (P6R only, +45 / −0; one import of `LeanSVM.Verify.HandlerLedger`):

| Theorem | Where | Content |
|---|---|---|
| `contract_rely` | P6R:802 | `a.Outcome pda s c ok next.accts` + `a.Foreign w.progId s.program` + `a.Foreign splTokenProgId s.program` + `LedgerFunds c` ⇒ `CoreRely w c next`. Proof: two `Outcome.protects` (Core and SPL owner) assembled into the three `CustodyFrame` clauses |
| `contract_step` | P6R:818 | Same premises + `p.cpiBearing = true`, over `executeChainTxn c s.program p.dispatch s.metas s.signers ix` ⇒ `CompiledPercolator6Step w p c next ∧ LedgerFunds next` (via `.companion` and `Outcome.ledger`) |
| `cancel_step` | P6R:833 | `contract_step` at `cancelContract`, with `cancel_refines S tag` as the outcome; the two `Foreign` goals close by `simp` to `pid ≠ w.progId`, `pid ≠ splTokenProgId` |

**lean-svm 8a5c936 → c65f8d4** (`Verify.lean` +1, HC +83 / −8, HL +50 new):

| Item | Where | Note |
|---|---|---|
| `foreign_frame` | HC:111 | Strengthens `foreign_data`: an account whose owner the call tree is `Foreign` to keeps its data **and its lamports cannot decrease**. The data half was already covered for `transfer`; the new lamports bound uses `Enabled`'s source-owner and no-overflow conjuncts. `foreign_data` is kept as its `.1` |
| `Protects` | HC:268 | Committed ownership boundary: every live account of `owner` survives up to lamports; every nonempty `owner` account afterwards existed before (up to lamports) |
| `Outcome.lookup` | HC:288 | Each key is unchanged, or a writable slot of an *enabled* transaction holding `a.apply` (reaped at 0 lamports) |
| `Outcome.protects` | HC:302 | `Outcome` + `Foreign owner` + writable keys live (nonzero lamports) ⇒ `Protects owner c result` |
| `Outcome.native` | HL:10 | `Foreign splTokenProgId` ⇒ `NativeAccounting c next` (native SPL records only credited, never eroded) |
| `Outcome.ledger` | HL:36 | `Foreign splTokenProgId` + `LedgerFunds c` ⇒ `LedgerFunds next` |

All of HC/HL is generic over contracts and proved once. The covered case also includes rollback (`ok = false`), where
`Outcome` forces `result = c.accts`.

## 2. Premises (Q2)

`cancel_step` (P6R:833-838):

| Premise | Class | Note |
|---|---|---|
| `S : LocalTxSetup c (cancelMetas receipt owner) sg ix pid` | PRE (tx shape) | Data sizes, `MAX_TX_ACCOUNTS` meta bound, packet size, distinct keys. **Metas are fixed** to `[receipt (w), owner]` |
| `tag : byteArrayRead ix 0 = 5` | PRE (input) | Opcode |
| `core : pid ≠ w.progId`, `token : pid ≠ splTokenProgId` | CFG | Deployment facts |
| `funds : LedgerFunds c` (AF:15) | PRE for one step / **MID in a trace** | Every live account has nonzero lamports and every native SPL record is over-backed. Pre-state only, but see below |
| `sg` | arbitrary | No `Funded`, no `P.Signed`, no `AgavePolicy` |

- **Generic lemmas:** in `contract_rely` / `contract_step` the `run : a.Outcome …` premise is assumed behaviour until a
  handler's `*_refines` supplies it; `bearing : p.cpiBearing = true` is CFG.
- **No assumed behaviour in `cancel_step`.** The step's effect comes from `cancel_refines` (compiled success ⇔ `Enabled`, DB = commit),
  which takes only `S` and `tag`.
- **`CoreRely` (#220):** removed as a premise for this step only. `CompiledPercolator6Step.companion` (RG:205) still
  carries `rely` as a constructor field, so `percolator6_compiled_trace_safe` (P6R:492) and `compiled_6prog_trace_facts`
  (RG:243) remain conditional on it per companion step.
  - This is not the first discharge for CancelWithdraw. `local_rely` (P6R:682) and `queue_refines` (P6R:723),
    both pre-existing, already derive `CoreRely` for *committed* vault/insurance request and cancel steps, under
    `ExitStep` (so `Funded` + `P.Signed`) and an owner-of-dirty-keys premise.
  - What `cancel_step` adds: rejected attempts, any signer list, no `Funded` / policy / owner premise, `LedgerFunds next`
    as a conclusion, and a generic contract-level lemma instead of a per-`ExitStep` one.
- **`LedgerFunds` is not threaded through a trace.**
  - `LedgerTrace` (CCB:126) has `start` / `idle` / `external` / `core` constructors and no companion or contract
    constructor.
  - `CompiledPercolator6Trace` (RG:237) carries no ledger.
  - The `.core` and matcher constructors do not return `LedgerFunds`.
  - So in an interleaving, `LedgerFunds` at each cancel pre-state must be supplied separately. `cancel_step` has zero
    consumers (`git grep cancel_step` hits only its own definition and PROOFS.md:1528).
  - The commit message's "prove CoreRely and ledger funding from the initial ledger" is true for one step, not for a
    trace.
- **`StepScope.funds` / `NativeAccounting` (#227 / #229):**
  - `NativeAccounting` is *derived* for contract steps that avoid SPL (`Outcome.native`, HL:10). That is a real #229
    advance for that class.
  - `StepScope` (`TypedChainComposition.lean:317`), `LedgerTrace.core.accounting` and `.external.token` are untouched.
    Core steps still get `NativeAccounting` from per-handler `HandlerBoth` / `vaultOps_accounting` via
    `LedgerTrace.handler` (CCB:168), as before.

## 3. Ledger (Q3)

- **Checker:** 21 / 0 / 0 / 193 / 546 before and after. No fingerprint moved. Per the diff (+45 / −0) three theorems were added
  (`contract_rely`, `contract_step`, `cancel_step`); nothing was removed or changed (the index diff was not re-run).
- **Remap test.** The conclusion of `cancel_step` composed with `CompiledPercolator6Step.facts` is
  `w.Inv next ∧ Frozen ∧ splBal/vaultBal inequality ∧ no SPL debit`, from `w.Inv c` + `LedgerFunds c` + `S` + `tag`.
  The old statements of the WEAKER rows were checked against that shape:
  - `TypedShareLedgerOps.ins_dispatch_cancel_run`, `ins_cancel_effect`: SvmState-level backward specs over an
    **arbitrary** input (any account shape). `cancel_refines` / `cancel_step` cover the fixed 2-meta shape only, so they do
    not imply these. Not remapped.
  - `TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end`, `TypedCancelRequeue.ins_cancel_request_exists`:
    multi-stage cancel → re-request (→ withdraw) with payout bounds. The request / withdraw stages are untouched.
  - The pool-NAV, buffer-trace and no-dilution rows (`agaveTrace_general_pool_nav`, `interleaved_agave_module_pool_nav`,
    `history_pool_nav`, `compiled_core_and_pool_trace_nav`, `combinedBufTrace_refines_bufferTrace`,
    `lp_no_dilution_over_full_interleaved_trace`, `compiled_core_liveOps_discharge_ins_buf_laws`): conclusions are about
    insurance/buffer NAV, shares and `cumIn` / `cumOut`. `cancel_step` states nothing about them.
  - S10 trace and cross-program custody rows: those need a rely for Core- or SPL-calling companions or a
    `LedgerFunds`-carrying 6-program trace. Neither exists.
  - A sweep of WEAKER rows whose old statement mentions the insurance module together with `w.Inv` / `GlobalInv` / `Rely` /
    `splBal` / `Frozen` / custody found no row with the `.facts` conclusion shape. The `GlobalInv` hits are bounty-trace
    rows (`typed_chain_bounty_not_claimable_*`, `bounty_unconditional_witness`) and Token-2022 `RecordLift.vault`, which
    need trace-level or Core-handler steps.
- **Residuals refreshed (8):** the 7 rows tagged "#220 Stage 1 checked" (pool-NAV / buffer / no-dilution /
  liveOps-discharge) and `TypedCancelRequeue.ins_cancel_request_exists`. Pins and verdicts are unchanged. The regenerated
  `replacements.tsv` was diffed against 2a0b1bc's on `old_name`, `new_names`, `verdict` and `reviewed_fp`: 0 differences,
  8 reasons changed.

## 4. lean-svm 8a5c936 → c65f8d4

- **Changed:** `LeanSVM/Verify.lean` (+1 import), HC (+83 / −8), HL (+50, new). `CheckedDispatch`,
  `Compiler/CertifiedAdmissibility`, `World`, `Compiler/*`, `HandlerStore` and `HandlerCertified` are untouched.
- **`HandlerContract` gains a custody layer** (`foreign_frame`, `Protects`, `Outcome.lookup`, `Outcome.protects`) and HL a
  funding layer. Both are generic and are the right shape for #220 Stage 2 for handlers that stay off Core and SPL.
- **The ELF lift is still unused.** `git grep Validates.checked` under `Percolator/` at de890ba returns 0 hits (#232 ask 3).
- **Forbidden constructs:** none added. A grep of the added lines for
  `axiom`/`sorry`/`admit`/`native_decide`/`unsafe`/`partial def` returns 0 in each repo.

## 5. LOC

**Verify: 42,374 → 42,419 (+45)** in 101 files, all in P6R. That is +252 since 7666726, and 2,419 over the 40K goal.
PROOFS / README state 42,419 correctly.

- **Running total for the contract path:** Op 14 +143, cancel +111, six-program bridge +45. Nothing is retired yet.
- The +45 is cheap for what it gives, because the work is generic in lean-svm. But it sits beside `local_rely` (about 35
  lines, P6R:682) and `insurance_cancel_refines` (P6R:883), which still derive the same CancelWithdraw step through
  `ExitStep` with `Funded` + `P.Signed`. CancelWithdraw now has three refinement routes and two `CoreRely` routes.

## 6. Verdict and asks (all fit #220 / #229 / #232; no new issue)

**#232 ask 4 is half met.** A contract `Outcome` now reaches `CompiledPercolator6Step` (and through `.facts`, Core
`Inv` / `Frozen` / custody) for one handler. It does not reach `OpContract` / `InsStep`, any trace theorem, or the share
ledger. Asks 1–3 are unchanged.

- **Commit-message claims:** #229 holds for the contract class (`NativeAccounting` / `LedgerFunds` derived per step).
  #176: one companion step shape gains an unconditional six-program step; the trace theorems are untouched. #232: see
  above.
- **Docs, minor:** PROOFS.md:1528-1530 says `cancel_step` "embeds both outcomes in the six-program trace", and "For a
  program distinct from Core and SPL Token, initial ledger funding suffices for custody and continued backing of the
  ledger". The second sentence holds only for contract-built handlers whose call tree is `Foreign` to both. Hand-written
  companion handlers and Core/SPL-calling ones are not covered. "Embeds … in the trace" means "is a step of"; no trace
  carries the funding premise. Not filed: it is a wording scope, and the G2 row correctly keeps #220 Stage 2 open.

Asks, in order of leverage:

1. **(#232 ask 1, unchanged) Generic `Validates`.** No progress. Each further contract handler still costs a hand-written
   forward and backward SolanaM proof (about 85-100 LOC).
2. **(#220 Stage 2 / #229) Thread the ledger.** Add a `contract` (or funded companion) constructor to `LedgerTrace`, or a
   `LedgerFunds`-carrying `CompiledPercolator6Trace`, whose companion step takes a contract `Outcome` instead of `rely`.
   Then prove one trace theorem from `w.Inv c₀ ∧ LedgerFunds c₀` alone. Today `cancel_step` has no consumer.
3. **(#220 Stage 2) Handlers that call Core or SPL.** `Foreign` excludes them by construction. They need an
   assume/guarantee at the `invoke` node (the Core state transition, the SPL transfer law) instead of a frame. This is
   where the money-moving rows (S01 / S03 exits, pool NAV) live.
4. **(#232 ask 2) Retire what is subsumed.** Derive `insurance_cancel_refines` / the `queue_refines` cancel instance from
   `cancel_refines` + `cancel_step`, or drop them; and drop `local_rely` once request is contract-built.
5. **(#232 ask 4, remainder) `Outcome → OpContract` / `InsStep`.** That, plus ask 2, is what would let pool-NAV and
   queue rows be restored.

**#232 status:** ask 4 half met (contract `Outcome` → 6-program step + `LedgerFunds`, CancelWithdraw only, no trace
consumer). Asks 1–3 open. No row restored; 546 WEAKER.

## Files

- `proof-ledger/REVIEW-de890ba.md` (this file).
- `proof-ledger/make_replacements.py`: new section `2a0b1bc..de890ba`, which refreshes 8 residuals.
- `proof-ledger/replacements.tsv`: regenerated, with pins at de890ba.
