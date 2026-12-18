# Proof-ledger review: de890ba → 5ba449b (lean-svm c65f8d4 → a0e812a)

- **5ba449b** "Check both insurance request outcomes and the exact cap on live pools" (parent de890ba). The commit
  says it "Advances #232 and #206".
- **lean-svm c65f8d4 → a0e812a**, one commit: a0e812a "Compose word-store validation directly with forward execution".

```
LEDGER de890ba: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (REVIEW-de890ba)
LEDGER 5ba449b: 21 same, 0 changed, 2 missing-unreviewed, 191 replaced-ok, 546 replaced-WEAKER   (before: 2 stale pins)
LEDGER 5ba449b: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (after this review)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`, plus the ledger indexer (`scripts/proof_ledger.py`). Nothing was built.

Abbreviations:

| Short | File |
|---|---|
| `IC` | `Percolator/Verify/InsuranceContract.lean` |
| `FWD` | `Percolator/Verify/PromiseInsBufDelayedExitFwd.lean` |
| `P6R` | `Percolator/Verify/Promise6ProgCompiledRefinement.lean` |
| `AIS` | `Percolator/Verify/AbstractInsuranceSpecs.lean` |
| `HS` | lean-svm `LeanSVM/Verify/HandlerStore.lean` |

**Result.**

- **(1) RequestWithdraw is now a `HandlerContract` instance.**
  - `requestContract` (IC:119) is `signed owner ; require (pending == 0) ; words receipt (requestFields …)`.
  - `request_enabled` (IC:125) gives `Enabled ↔ owner ∈ sg ∧ pending = 0`, **but only under `RequestReady`** (IC:85).
  - `validate_request` (FWD:412) and `request_refines` (FWD:434) give exact commit-or-rollback for opcode 4. The
    four metas are fixed, signers are arbitrary, and there is no `Funded` or `Signed` premise.
- **(2) `Validates` is still hand-written per handler (#232 ask 1: not met).**
  - `validate_request` (FWD:412-432, about 20 lines) is the backward half. It reuses the legacy symbolic-execution spec
    `compiled_requestWithdraw_live_binds_marketId` (AIS:964), strengthened in this commit by two conjuncts (signer,
    pending = 0).
  - `request_forward` (FWD:351-410, private) and the restated `request_exec` (FWD:142-224) are the forward half.
  - lean-svm adds only `Contract.execute_words` (HS:258). It is generic glue that turns a forward run plus a `writeWords`
    memory equation into `Encodes`, and it saves about 10 lines per handler. There is still no generic `Validates`.
- **(3) Bridge: yes, at step level; zero consumers.**
  - `request_step` (P6R:845) instantiates `contract_step` (P6R:818). It is the second instance after `cancel_step`.
  - The contract has no `invoke` leaf, so `Foreign` closes by `simp`. The Market read is not a CPI: `requested c pool mkt ix`
    reads `mktOf c mkt` from the pre-chain and bakes it into the word values. The Market meta is read-only.
  - `git grep request_step` hits only its definition and PROOFS.md:1525. `request_refines` is used only by
    `request_step`. `insurance_request_refines` (P6R:876) still goes through `ins_buf_request_withdraw_exists` →
    `ExitStep` (with `Funded` + `P.Signed`) → `queue_refines` / `local_rely` (P6R:723/682). `local_rely` is not retired.
- **(4) Ledger:** the 2 stale pins were re-reviewed. One is **STRONGER** (was EQUIVALENT); one is **verdict kept**
  (definitional re-pin). Two WEAKER residuals were refreshed. No row was restored.
- **(5) No legacy statement was weakened.** `exec_kinded` was deleted (replaced by the more basic `peek_kind`), and
  `request_exec` was restated. Neither is a ledger row, and the headline `ins_buf_request_withdraw_exists` is
  text-identical (§3).
- **(6) Verify 42,419 → 42,488 (+69)** in 101 files. That is now 2,488 over the 40K goal. lean-svm: +14 / −1 in HS only.
- **No forbidden construct.** **No new distinct issue.** The follow-ups fit #220 Stage 2, #232 and #206 (§6).

## 1. What changed

**Verify** (+240 / −171 in 4 files):

| Item | Where | Content |
|---|---|---|
| `queueFields` | IC:29 | The four queue words (pending, request slot, unlock slot, exit cap). `cancelFields` (IC:33) is now `queueFields 0 0 0 0 ++ [(startSlot, slot)]`, the same 5-element list as before |
| `InsPool`, `navRec`, `poolOf`, `mktOf`, `requestMetas`, `RequestReady`, `requested` | IC:63-111 | Moved verbatim from FWD (same namespace); about 50 of IC's +80 lines |
| `requestFields`, `requestContract` | IC:116/119 | New |
| `request_enabled` | IC:125 | `RequestReady ⇒ (Enabled ↔ owner ∈ sg ∧ pending = 0)` |
| `compiled_requestWithdraw_live_binds_marketId` | AIS:964 | Gains `owner.isSigner ≠ 0` and `pendingWithdrawShares = 0` (pre-state) on any successful compiled run |
| `peek_kind` | FWD:98 | Replaces `exec_kinded`. It is the plain `peekPoolKind` run equation; the old `TxExecution` lift is now done inline with `bind_ok` |
| `request_exec` | FWD:142 | Restated over `RequestReady` + view equalities (`eP`/`eR`/`eM`/`eReq`/`slot`). Its conclusion adds the `writeWords` memory equation |
| `request_forward` (private), `validate_request`, `request_refines` | FWD:351/412/434 | Contract validation and refinement |
| `ins_buf_request_withdraw_exists` | FWD:441 | Statement text identical; its proof is now `request_forward` + `exists_exit_step_of_txExecution` |
| `request_step` | P6R:845 | `contract_step` at `requestContract`; conclusion `CompiledPercolator6Step w .insurance c next ∧ LedgerFunds next` |

**lean-svm c65f8d4 → a0e812a** (HS +14 / −1, import `TxCommitFrame` → `TxForward`):

| Item | Where | Note |
|---|---|---|
| `Contract.execute_words` | HS:258 | Wraps a forward `TxExecution` whose post-state is `writeWords` over the pre-state into `Encodes c s ((words key fields).apply …)`. Generic over handler and fields. It lives in the `HandlerContract` namespace, but the file `HandlerContract.lean` is untouched |

## 2. Premises of `request_step` (Q: "both outcomes")

`request_step` (P6R:845-854):

| Premise | Class | Note |
|---|---|---|
| `S : LocalTxSetup c (requestMetas pool receipt owner mkt) sg ix pid` | PRE (tx shape) | Metas fixed to `[pool r, receipt w, owner r, mkt r]` |
| `R : RequestReady c pid pool receipt owner mkt ix` (IC:85) | PRE for one step / **MID in a trace** | 22 fields: tag/len, pool and receipt layouts + owner = `pid`, receipt bound to pool and owner, `0 < req ≤ shares`, `delay > 0`, `totalShares > 0`, **live market** (`mktOwn = pool.core`, magic, `marketId` match), **arithmetic** `navFit` / `capFit` / `slotFit`. `navFit` / `capFit` read Core market fields (`insurance`, `insFronted`, `buffer`), so in an interleaving they must hold at each request pre-state after arbitrary Core steps |
| `core : pid ≠ w.progId`, `token : pid ≠ splTokenProgId` | CFG | |
| `funds : LedgerFunds c` | PRE for one step / MID in a trace | Same as `cancel_step`; no trace threads it (REVIEW-de890ba §2) |

- **"Both outcomes" means the signer and pending checks only.** `request_enabled` characterizes those two. Every other
  handler check is the premise `RequestReady`, not part of `Enabled`. Unlike `cancel_step`, which covers every
  outcome of the 2-meta shape given only the tag, attempts outside `RequestReady` are outside the contract:
  - rejections for layout, amount, delay, overflow or a wrong market;
  - the **closed or replaced market commit**: a mismatched `marketId` commits with `exitCap = 0`
    (`insuranceModule_requestWithdraw_mismatched_marketId_zero_cap`, AIS:1122).

  Those transactions still need `CoreRely` as a premise in any trace. PROOFS.md:1526 states the market limit
  ("does not cover closed or replaced markets"); it does not mention the overflow / other-reject limit.
- **"Exact cap on live pools"** holds: `requested` (IC:111) fixes `exitCap = floorMulDiv(req, navRec kind mkt, total)`
  as a function of the pre-chain. This was already true for the committed case in `ins_buf_request_withdraw_exists`.
  What is new is the rollback half, any signer list, and dropping `Funded` / `Signed` for this shape.
- **`mktOwn` ties the market to `(poolOf c pool).core`, not to `w.progId`.** Nothing in `request_step` links the pool's
  stored core to the deployed Core. That does not matter for custody (the contract is `Foreign` regardless), but
  "live market" means "owned by the program the pool names". Not filed: that is a pool-initialization fact.

## 3. Ledger (Q3)

**Missing-unreviewed (2), both re-pinned:**

| Old row | Replacement | Verdict | Why |
|---|---|---|---|
| `TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId` | `AbstractInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId` (AIS:964) @e4cbd210275b | **STRONGER** (was EQUIVALENT) | Same hypotheses, ctx and transitive def hash (`explain_tdeps` empty). The conclusion adds two conjuncts: `s.readU8 (owner + accIsSignerOffset) ≠ 0` and `s.readU64 (receipt.data + pendingWithdrawShares) = 0`. The 1fe22d9 statement is the de890ba one verbatim, so the new statement strictly implies the old |
| `TypedInsCancelExists.ins_cancel_dispatch_exists` | `PromiseInsBufDelayedExitFwd.ins_buf_cancel_exists` (FWD:326) @dc1ddb88cea1 | STRONGER (kept) | Statement text and ctx identical. `explain_tdeps` names only `cancelFields` and `queueFields`. `cancelFields slot` unfolds to the same 5 (offset, value) pairs in the same order, so it is definitionally the same list |

**Statement-level sweep de890ba..5ba449b** (indexer, all theorems: 1728 → 1732 declarations):

- **Gone (1):** `FWD.exec_kinded`. `peek_kind` + `CheckedDispatch.bind_ok` re-derive it in two lines (as `request_exec`
  now does, FWD:210-213). It is a helper, not a ledger row.
- **Statement changed (2):** `compiled_requestWithdraw_live_binds_marketId` (STRONGER, above) and `FWD.request_exec`.
  - `request_exec` moved from raw-state guards (any `k`, `pmg`, `sn`, `ow`, `dl`, `mg`, …) to `RequestReady c` + view
    equalities tying `s` to a chain `c`. On its own it is not a superset of the old form: it needs a chain whose views
    match `s`. But it is an internal `section Runs` lemma whose only consumer is `request_forward`. The user-facing
    `ins_buf_request_withdraw_exists` is text-identical, and the new conclusion is stronger (it adds the memory
    equation). Not a lost guarantee.
- **Fingerprint-only (10):** cancel lemmas and `ins_buf_cancel_exists` via `cancelFields` (definitional).
  `ins_buf_request_withdraw_exists`, `…_matures_after_delay` and `ins_buf_cancel_and_rerequest_exists` moved only
  because the new section notations `rs` / `rc` and the new defs entered scope.
  - `insurance_request_refines` and `PromiseInsBufWithdrawFwd.delayed_settlement` report `cancelMetas → GONE`.
    `requestMetas` keeps its hash (447fedb7c0c0); only `cancelMetas` left their closure. That is consistent with an
    indexer artifact (in de890ba `requestMetas` sat in FWD after `local macro "slot!" … simp [cancelMetas]`; in IC there
    is no such macro), not with any change to a definition.
- **Requeue / exact-cap / request WEAKER rows (remap test).** The new facts (`request_refines` / `request_step` under
  `RequestReady`, fixed metas, chain level) were tested against each old statement:

| Row | Old statement | Remapped? |
|---|---|---|
| `TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists` | SvmState, arbitrary input, `ReqHyps` incl. dead-market cap-0 branch | No: still live-market-only. Residual refreshed |
| `…handleRequestWithdrawK_exists` | Same, at `handleRequestWithdrawK kind` | No, same reason |
| `…ins_requestWithdraw_live_witness` | Concrete fixture, cap = 40 | No: no fixture in Verify; `request_refines` is generic but would need a concrete `RequestReady` instance |
| `TypedWithdrawQueueNi.insRequest_receipt_ni` | Backward over **any** successful run: signer, stored owner = signer key, and `InsRecKept` for every other shielded receipt in input memory | No. The signer half is now in AIS:964, but stored-owner = signer and the shielded-receipt frame over arbitrary input are not (`git grep -E 'InsRecKept|Shielded'` under `Percolator/` at 5ba449b: 0 hits; `request_refines` frames only at chain level, fixed metas, under `RequestReady`) |
| `TypedCancelRequeue.ins_cancel_request_exists` | Cancel → sync → re-request (any kind, ReqHyps) | No: no theorem composes `cancel_step` with `request_step`, and the re-request half is still live-only. Residual refreshed |
| `TypedCancelRequeue.ins_cancel_requeue_cap_growth` | Re-requested cap ≥ old cap under NAV growth | No: nothing relates two `requested` caps across steps |
| `TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end` | Cancel → re-request → withdraw with payout bounds | No: the withdraw stage is untouched and there is no composition |
| `TypedGenesisNonFlatExits.ins_delayed_request_and_withdraw_from_genesis` | Genesis + scoped trace → request → withdraw | No: no trace consumer |

- **Pool-NAV / buffer / no-dilution rows (#220 Stage 1 checked):** `request_step` states nothing about NAV, shares or
  `cumIn` / `cumOut`. Not remapped, and residuals were not touched.
- **Regenerated `replacements.tsv`** was diffed against de890ba's on `old_name` / `new_names` / `verdict` / `reviewed_fp` /
  `reason`. Exactly 4 rows differ: the 2 re-pins plus the 2 refreshed residuals (`ins_cancel_request_exists`,
  `ins_requestWithdraw_dispatch_exists`, reason only). The other 735 rows changed only `reviewed_at`.

## 4. lean-svm c65f8d4 → a0e812a

- **Changed:** `HandlerStore.lean` only (+14 / −1). `CheckedDispatch`, `Compiler/CertifiedAdmissibility`, `World`,
  `Compiler/*`, `HandlerContract.lean`, `HandlerLedger` and `HandlerCertified` are untouched.
- `execute_words` is the right generic shape for the forward-encoding half. It is not a generic `Validates`. The
  backward half (success ⇒ `Enabled`) is still per handler, here via a per-handler symbolic-execution spec.
- **The ELF lift is still unused at 5ba449b.** `git grep -c Validates.checked 5ba449b -- Percolator` returns 0 (#232 ask 3). It is first used at 8d2d566 (see REVIEW-8d2d566.md).
- **Forbidden constructs:** none added. A grep of the added lines for
  `axiom`/`sorry`/`admit`/`native_decide`/`unsafe`/`partial def` returns 0 in each repo.

## 5. LOC

**Verify: 42,419 → 42,488 (+69)** in 101 files. That is +321 since 7666726, and 2,488 over the 40K goal.
PROOFS / README state 42,488 correctly.

| File | +/− | Note |
|---|---|---|
| IC | +83 / −3 | About 50 lines moved in from FWD; about 30 new (contract, `request_enabled`) |
| FWD | +138 / −165 | Moves out, `request_exec` restated, +`validate_request` / `request_refines` (about 30) |
| P6R | +14 / −1 | `request_step` |
| AIS | +5 / −2 | Two conjuncts |

- **Running total for the contract path:** Op 14 +143, cancel +111, six-program bridge +45, request +69. Nothing is
  retired.
- RequestWithdraw now has two refinement routes: `request_refines` and `ins_buf_request_withdraw_exists` →
  `insurance_request_refines`. It has two `CoreRely` routes: `request_step` and `local_rely` via `queue_refines`.

## 6. Verdict and asks (all fit #220 / #232 / #206; no new issue)

- **#206 (per-opcode OpContract):** advanced partially for opcode 4. The `iff` holds only inside the `RequestReady`
  domain, and there is no total `Enabled` over all inputs. That is the same domain restriction #206's G3 rows hit
  (dead-market and overflow cases).
- **#232:** ask 1 (generic `Validates`) is not met, although `execute_words` is a small generic step. Ask 2 (retire
  duplicates) is not met; duplicates grew. Ask 3 (ELF lift) is unused. Ask 4 now has two contract → 6-program step
  instances (cancel, request), still with no trace consumer.
- **Docs, minor:** PROOFS.md:1522-1526 is accurate on the market limit, but "proves exact commit or rollback for
  opcode 4" reads as total. It holds only under `RequestReady`, so overflow / bad-layout rejections are not covered.
  PROOFS.md:1533-1535 (`cancel_step` "embeds … in the six-program trace") is unchanged from REVIEW-de890ba. Not filed:
  wording scope.

Asks, in order of leverage:

1. **(#232 ask 1, unchanged) Generic `Validates`.** Per handler, the backward half still needs a symbolic-execution spec
   and the forward half a hand-written run (`request_exec` alone is about 80 lines).
2. **(#220 Stage 2 / #229) Thread the ledger.** `cancel_step` and `request_step` both have zero consumers. A
   `LedgerFunds`-carrying companion constructor would let one trace theorem use both. It would also give the missing
   cancel → re-request composition (`ins_cancel_request_exists` family).
3. **(#206) Widen `request_enabled` to a total contract for opcode 4.** Make the live-market, layout and fit checks
   part of `Enabled` (a `require` on chain reads), and give the closed-market cap-0 commit its own branch. Then
   `request_step` needs no `RequestReady`, and the dead-market rows (`ins_requestWithdraw_dispatch_exists`,
   `handleRequestWithdrawK_exists`) become restorable.
4. **(#232 ask 2) Retire what is subsumed.** Derive `ins_buf_request_withdraw_exists` / `insurance_request_refines` from
   `request_refines`, the same way the cancel path should be, and drop `local_rely`.

**#232 status:** ask 4 has two instances (cancel, request; no trace consumer). Asks 1–3 are open. No row restored;
546 WEAKER.

## Files

- `proof-ledger/REVIEW-5ba449b.md` (this file).
- `proof-ledger/make_replacements.py`: new section `de890ba..5ba449b`, with 2 re-pins (1 STRONGER, 1 kept) and 2 residuals
  refreshed.
- `proof-ledger/replacements.tsv`: regenerated, with pins at 5ba449b.
