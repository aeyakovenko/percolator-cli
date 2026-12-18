# Proof-ledger review: d1a497b → d46f3a6 → 40245d6 (lean-svm 643880a → ef836a4 → 2bd33f1)

This review covers two upstream commits:

- **d46f3a6** "Generate the complete insurance withdrawal request from one checked update" (#232). Parent d1a497b.
  lean-svm 643880a → ef836a4 ("Compile pure account queries and checked updates with exact error and commit proofs":
  new `Verify/Query.lean` +164, `Verify/QueryDecode.lean` +76, `Verify/QueryUpdate.lean` +207, `World.lean` +24 / −7).
- **40245d6** "Prove insurance queue alias rollback and zero-cap request liveness" (#232). Parent d46f3a6.
  lean-svm ef836a4 → 2bd33f1 ("Derive strict parser rollback from aliased account keys": new `Verify/StrictInput.lean` +104).

```
LEDGER d1a497b: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (REVIEW-d1a497b)
LEDGER d46f3a6: 21 same, 3 changed, 4 missing-unreviewed, 186 replaced-ok, 546 replaced-WEAKER   (before this review)
LEDGER 40245d6: 21 same, 3 changed, 4 missing-unreviewed, 186 replaced-ok, 546 replaced-WEAKER   (before; same 7 rows)
LEDGER 40245d6: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (after; 3 WEAKER reasons narrowed)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` in `/home/ubuntu/build-tree/read-bec5e1c` and
`/home/ubuntu/build-tree/lean-svm`, plus the ledger indexer. Nothing was built.

Abbreviations: as in REVIEW-d1a497b (`IC` = `InsuranceContract.lean`, `FWD` = `PromiseInsBufDelayedExitFwd.lean`,
`P6R`, `AIS` = `AbstractInsuranceSpecs.lean`), plus `Q` / `QD` / `QU` = lean-svm `Verify/Query.lean` / `QueryDecode.lean`
/ `QueryUpdate.lean`, `SI` = lean-svm `Verify/StrictInput.lean`.

## Result

**#232 ask 1, one line:** met for RequestWithdraw as well as CancelWithdraw. `handleRequestWithdrawK` is now generated from
one `Query.Update` value (`requestAction`), and its `Validates` is proved once in lean-svm (`Query.Update.verify`). The
generator now covers a read of a second and third account (pool, market), a branch on market liveness, and a computed cap
(checked `mulDiv`, checked `add`). Every other handler is still hand-validated.

- **(1) Program code is generated from one value (d46f3a6).**
  - `quote kind : Query Pos 9 (UInt64 × UInt64 × UInt64)` (InsuranceModule.lean:793) holds every check and read.
    `requestAction kind : Query.Update Pos 9 …` (:826) has `target := .receipt`, `read := quote kind`,
    `compute := slot + delay` (checked), four `Writes.put` fields and the event.
  - `handleRequestWithdrawK kind input := parseStrict4 …; (requestAction kind).run getClockSlot ⟨slot, ix, progId⟩` (:840).
  - The contract is the same value: `requestContract c pid pool receipt owner mkt sg ix :=
    (requestAction (poolOf c pool).kind).model (requestInput …) c.slot` (IC, `abbrev`). `model` is
    `.words receipt fields` when the pure `eval` succeeds and `.require false` otherwise.
- **(2) The generic theorem is `Query.Update.verify` (QU, lean-svm ef836a4).**

  | Premise | Class | Discharged for request by |
  |---|---|---|
  | `safe : u.Safe` (on any successful `eval`: target writable, owned by pid, fields fit in its data) | PRE (pure, per action) | `request_layout` (IC:113) |
  | `S : LocalTxSetup c ms sg ix pid` | PRE (tx shape, distinct keys) | caller |
  | `index : ι → Fin ms.length` | PRE | `requestIndex` (pool 0, receipt 1, owner 2, mkt 3) |
  | `time : TxExecState … clock … c.slot w` | per-program clock lemma | `fwd_clock_of getClockSlot` (StackRoom 41, alignment) |
  | `route : prog st = u.run clock (cursor S index) st` | per-program dispatch | `dispatch_eq_of_opcode` + `peek` + `strict4` (FWD) |

  Conclusion: `Verified (u.model x c.slot) … prog (dirtyData [target]) (u.Written …)`, i.e. commit exactly the `eval`
  words when `eval` succeeds, reject otherwise, plus the framed forward run. Under it, `Query.decode` (QD) shows the
  serializer implements every query primitive, including reads in the 10,240-byte growth padding of short or empty
  accounts (they return zero: new `serializeTx_data_byte_padded`, World). That is what makes the eager market reads total
  on a closed or undersized market account.
  - **Shape covered:** one target account; pure reads of keys, owners, writable / signer flags, sizes, u8 / u32 / u64
    fields and ix words of any named account; `branch`; checked `add` / `mulDiv`; one clock read; word stores to the
    target; one `log64`. **Not covered:** CPI, lamport moves, writes to two accounts, account creation / close. So
    Deposit, Withdraw, CloseReceipt and every Core handler remain hand-validated.
  - Error codes: `Query.Update.performs` proves the program returns **exactly** the `eval` error code, but `model` maps
    every error to `.require false`, so the exported `Verified` / `Outcome` says only "rejected". The code is not part of
    the public contract (unchanged from the old `validate_request`).
- **(3) Request contract now covers every opcode-4 transaction on the four metas.**
  - `request_verified` (FWD:248), `request_refines` (FWD:270) and `request_checked` (FWD:280) take only
    `S : LocalTxSetup c (requestMetas …)` and `tag : byteArrayRead ix 0 = 4`. Short packets, arithmetic overflow, wrong
    signer, pending request, stale market: all are inside `Validates`.
  - `request_step` (P6R:870) now takes `tag` instead of `RequestReady`, so rejected and closed-market requests also yield
    `CompiledPercolator6Step`, `LedgerFunds` preservation and `Appends` (still with `ExistingFunded`).
  - `request_checked` lifts the contract to the pinned ELF under assumed `CheckedArtifact` +
    `CheckedCursorRuntimeObligations` (G6). It has no consumer, like `cancel_checked`.
- **(4) Closed / replaced market (40245d6).** `RequestReady` (IC:86) no longer requires `mktOwn` / `mktSize` /
  `mktMagic` / `mktId`. New `matching c pool mkt` (owner = pool.core, size, magic, marketId) and
  `requestCash = if matching then navRec else 0`. `requested.exitCap` uses `requestCash`. `stale_cap`: a non-matching
  market gives `exitCap = 0`. `navFit` is now conditional on `matching`, and `capFit` is stated on `requestCash`. So
  `price`, `request_enabled`, `ins_buf_request_withdraw_exists`, `ins_buf_cancel_and_rerequest_exists`,
  `insurance_request_refines` and `request_safe` all cover the dead-market cap-0 commit with **unchanged statement text**.
- **(5) Aliased accounts (40245d6).** `QueueAlias ms ix` = opcode 5 with a repeated key among the first 2 metas, or
  opcode 4 with a repeated key among the first 4, with **any extra trailing accounts**. Under `AgaveTxBounds` only:
  `alias_error` (dispatch returns exactly `PErr.aliasedAccounts` (109) at every sp, before any signer check, clock read or
  write), `alias_rollback` (`executeChainTxn … = c`) and `alias_checked` (ELF outcome, under G6). Generic part:
  lean-svm `StrictInput.Rejects` / `.rollback` / `.checked`, `pair`, `four`, `opcode`. This closes REVIEW-483c8ae ask 4
  ("prove the reject outcome when `key 0 = key 1`") for both queue ops.
  - Residual: `request_verified` fixes `ms = requestMetas`. So a non-aliased opcode-4 tx with trailing accounts, or
    with the owner / pool / market writable (owner = fee payer), is outside it. Cancel's `cancel_record` already
    handles any `ms`. This is proof-scope only, with no user-money effect (§1c).
- **(6) Does `insurance_module.so` change? Pin unchanged; byte identity not reproduced by us.**
  - Only `Percolator/InsuranceModule.lean` changed (d46f3a6; 40245d6 touches no program file). The
    `TypedCertifiedInsuranceModule` pin is untouched: 27976 B, sha `2bfb6190…18ea`. Upstream's commit body claims
    "Exact 27976-byte insurance ELF".
  - My unfolding of `Update.run` / `quote` against the old body (table below) finds the **same** SolanaM program. No
    behavioural diff: same require order, error codes, reads, operand order, stores, log and arithmetic helpers.
    `requestNav` stays a `@[noinline]` call through `Query.specialize … rfl`. No CU claim.
  - Deploy relevance: none if the certify step reproduces `2bfb6190…`. The live r16 insurance program needs no
    redeploy for this change. That holds only if that hash reproduces, and we did not rebuild.
  - Note: `InsuranceModule.lean` now imports `LeanSVM.Verify.QueryUpdate` (the program file depends on a Verify module).
    That is harmless if the ELF is byte-identical.

  | Old line (d1a497b) | New (d46f3a6, unfolded) | Same? |
  |---|---|---|
  | `parseStrict4 … PErr.aliasedAccounts` | unchanged, before `run` | yes |
  | `require (ix.len >= 9) invalidInstructionData` | `Update.run`: `require (p.ix.len >= len)` with `len = 9`, first | yes |
  | writable(receipt) / signer(owner) | `check (← writable receipt)` / `check (← signer owner)`, same codes | yes |
  | `checkInsPool pool progId` | `Query.specialize (…) (fun p => checkInsPool (p.slot pool) p.pid) rfl` | yes (rfl) |
  | `pubkeyEq (ownerPtr receipt) progId` / size / magic / pool / owner | `same (.owner receipt) .program`, … `same (.field receipt owner) (.account owner)` (same pointer order) | yes |
  | `loadU64 ix.ptr 1`, >0, delay, mkt key, totSh, le, pending | `arg 1`, … in the same order and codes | yes |
  | `if (← own) && (← len) && (← magic) && (← id == poolId)` (4+1 reads hoisted) | `branch ((← same …) && (← size mkt) … )`, same hoisted reads in the same order | yes |
  | `requestNav kind mData` / `pure 0` | `specialize (navQuote kind) (requestNav kind …) rfl` / `pure 0` | yes |
  | `mulDiv64 reqShares nav totSh` (= `Math.mulDiv64`) | `Query.mulDiv` → `Math.mulDiv64` | yes |
  | `getClockSlot; checkedAdd64 curSlot delay` | `clock`, then `Scalar.add slot q.2.1` → `checkedAdd64` | yes |
  | `storeU64` pending, requestSlot, unlock, exitCap; `log64 EVT req unlock cap slot` | `Writes.put` ×4 in the same order (`RecordAction` `Writes.emit` = store chain, then `done`); `Event.emit` = `log64 EVT q.1 unlock q.2.2 slot` | yes |

  Verified by unfolding, not built.
- **(7) LOC.**
  - Verify 42,537 (d1a497b) → 42,494 (d46f3a6, −43) → **42,560** (40245d6, +66). Net **+23**, still 2,560 over the 40K
    goal.
  - `InsuranceModule.lean` 871 → 887 (+16). The ~40-line hand-written handler body became a ~50-line `quote` / `requestAction` plus a 6-line handler.
  - lean-svm +472 / −7 (ef836a4) and +105 (2bd33f1). The proof moved into the SDK: `request_exec` (~85 lines) and
    `validate_request` are gone, replaced by generic `Query.Update.verify` + `decode`.
  - README / PROOFS / INVARIANTS still quote `13,114` implementation LOC at 40245d6; the +16 is not reflected.
- **(8) lean-svm pins.** Of `CheckedDispatch` / `CertifiedAdmissibility` / `World` / `Compiler/*` / `RecordAction` /
  `HandlerGuard`, only `World.lean` changed (ef836a4), and only by adding a theorem (`serializeTx_data_byte_padded`;
  the old `serializeTx_data_byte` is now a corollary). `serializeTx` itself is untouched. No `Compiler/*` change.
- **(9) No forbidden construct** (`sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` / `extern` / `unsafe`)
  in the added lines of either repo over d1a497b..40245d6 / 643880a..2bd33f1.
- **(10) Indexer note.** The tclosure of the request rows now reaches `requestAction` / `quote` / `navQuote` / `Pos`, so
  the fingerprint covers the check list and field list (unlike `cancelAction` in REVIEW-483c8ae). It does not reach the
  lean-svm combinators (`Update.run`, `Query.*`). The ELF sha pin is the guard for those.

## 1. Ledger rows

### 1a. The 7 changed / missing-unreviewed rows: verdicts kept

For every row below, the statement text and section context are identical across d1a497b → d46f3a6 → 40245d6. The
indexer's `explain_tdeps` lists only `handleRequestWithdrawK` (body) plus new reachable `Pos` / `quote` / `navQuote` /
`requestAction`. 40245d6 moved none of these fingerprints again.

| Row (1fe22d9 name) | Replacement | Verdict | Note |
|---|---|---|---|
| `TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer` | `AIS.compiled_requestWithdraw_locks_timer` | EQUIVALENT (kept) | proof now `svm_query_run [handleRequestWithdrawK, requestAction, quote]` before `svm_symexec` |
| `TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer` | same | EQUIVALENT (kept) | same |
| `TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay` | `AIS.compiled_requestWithdraw_requires_delay` | EQUIVALENT (kept) | untouched text |
| `TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId` | `AIS.compiled_requestWithdraw_live_binds_marketId` | STRONGER (kept) | old consumer `validate_request` deleted; reason refreshed |
| `TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap` | `AIS.…_zero_cap` | EQUIVALENT (kept) | backward cap-0 spec still present |
| `TypedCertifiedInsuranceModule.entry_ok_iff` | `certified_insuranceModule_withdraw_sound` | EQUIVALENT (kept) | moved via dispatch only |
| `TypedInsCancelExists.ins_cancel_dispatch_exists` | `FWD.ins_buf_cancel_exists` | STRONGER (kept) | moved via dispatch only |

### 1b. Retired RequestWithdraw statements: every one equal-or-stronger

| Retired (d1a497b) | Replacement (40245d6) | Tx shapes | Verdict |
|---|---|---|---|
| `validate_request (S, R)`: Validates of the old `seq signed (seq (require pending=0) (words …))` under live-market `RequestReady` | `request_verified (S, tag)` (generic `Query.Update.verify`) | old: `RequestReady` only. new: **every** opcode-4 tx on the 4 distinct metas (short ix, overflow, wrong signer, pending, stale / closed / replaced market, aliased → `alias_error`) | STRONGER |
| `request_refines (S, R)` | `request_refines (S, tag)` | as above. On the `RequestReady` domain, `request_enabled (S, R)` gives the same `Enabled ↔ owner ∈ sg ∧ pending = 0`, and `price` makes the committed words `requestFields (requested …)`, the same commit as before | STRONGER |
| `request_step (S, R, …)` | `request_step (S, tag, …)` | rejected and closed-market commits now also give the six-program step / `LedgerFunds` / `Appends` | STRONGER |
| `request_enabled (R)` | `request_enabled (S, R)` | gains `S` (always present at every use); `R` is now wider (dead market allowed) | EQUIVALENT-or-STRONGER |
| `request_exec`, `exec_dispatch`, `peek_kind`, `fwd_nav` / `navOf` / `views_match` / `liveMkt` | `request_verified` + `peek` (FWD) + `QD.decode` | helpers; their content is subsumed | n/a (helpers) |
| `RequestReady` with `mktOwn` / `mktSize` / `mktMagic` / `mktId` | `RequestReady` with `matching` / `requestCash` | the closed-market zero-cap commit is now inside every typed theorem (`stale_cap`) | STRONGER |
| `requested.exitCap = floor(req·navRec/tot)` | `floor(req·requestCash/tot)` | equal when `matching`; 0 otherwise, which is the program's behaviour | EQUIVALENT (matches ELF) |

Aliased-key transactions (repeated key among the first 2 metas for opcode 5, or the first 4 for opcode 4, any trailing
accounts) are now covered by `alias_error` / `alias_rollback`. No ledger row covered them before
(`grep alias|dup` on the rows finds none), so this is coverage gained with no row to move.

### 1c. Restore test: dead-market gap closed, no row restored

REVIEW-5ba449b ask 3 said the dead-market rows "become restorable" once `request_step` needs no `RequestReady` and the
closed-market cap-0 commit has its own branch. Both are now true. The rows still fail the equal-or-stronger test on
**transaction shape**, so they stay WEAKER with narrowed reasons.

| Row | Old statement | New best | Lost shape | Verdict |
|---|---|---|---|---|
| `TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists` | `ReqHyps` on an arbitrary `SvmState` wherever `parseStrict4` succeeds, **any writable / signer flags, any trailing accounts**, incl. `reqLive = false` → cap 0 → dispatch ok ∧ `ReqPost` | `request_verified` + `request_enabled (S, R)` + `price` (+ `ins_buf_request_withdraw_exists` with `Funded` / `P.Signed`): dispatch commits exactly the receipt words of `requested …` (`exitCap = 0` when not `matching`), nothing else written | `ms = requestMetas` = `[pool ro, receipt w, owner ro-signer, mkt ro]` exactly | WEAKER (reason narrowed) |
| `TypedInsRequestCloseExists.handleRequestWithdrawK_exists` | same at handler level, any `kind` | same; `kind` fixed to the pool's byte | same, plus arbitrary `kind` | WEAKER (reason narrowed) |
| `TypedCancelRequeue.ins_cancel_request_exists` | cancel dispatch, `InsRequeueSync` to an arbitrary `s2`, `InsReqPrep` re-request (incl. dead market) | `ins_buf_cancel_and_rerequest_exists` (FWD:342): cancel ExitStep then re-request ExitStep on the committed chain, final receipt pinned; `RequestReady` now covers dead markets | fixed `cancelMetas` / `requestMetas`; adds `Funded` / `P.Signed` | WEAKER (reason narrowed) |

**Why the shape matters for users.** Agave serializes message-level writability. When the owner is also the fee payer,
which is the CLI's normal transaction (`insRequestWithdraw` marks owner `r(owner, true)`, but the payer is writable in
the message), the program sees the owner as **writable**. That transaction is not a `requestMetas` instance, so no new
theorem describes it. The program does not check owner writability, so it behaves the same. This is a proof-scope gap,
not a money gap. Cancel has the same limit at the `ExitStep` / `Funded` level (`cancel_record` is generic in `ms`, but
`ins_buf_cancel_exists` is not). The precedent `ins_cancel_dispatch_exists` (STRONGER over fixed `cancelMetas`) was
graded before this was noticed; it is left as is here and flagged in ask 4.

**Clarification of REVIEW-d1a497b:** "no theorem composes cancel → request" should read "no **`LedgerTrace` /
`GlobalSafe`** theorem composes them" (#229). `ins_buf_cancel_and_rerequest_exists` (since 128902b) composes them at
the `ExitStep` level. The 8 WEAKER reasons refreshed there stay WEAKER: they need pool NAV / LpHolding / payout over
histories. A sweep of the WEAKER reasons for `RequestReady` / cap-0 / live-market wording finds only these rows.

`ins_requestWithdraw_live_witness` (a concrete positive-cap witness) stays WEAKER, because there is no concrete
non-vacuity instance on the new path.

## 2. lean-svm 643880a → ef836a4 → 2bd33f1

| Item | Where | Note |
|---|---|---|
| `Query ι len α` (`run` / `eval` / `valid`), `pure` / `bind` / `branch` / `check` / `same` / `writable` / `signer` / `size` / `byte` / `tag` / `word` / `arg`, `specialize`, `Scalar.add` / `mulDiv` | Q | read-only computation with an inlined SolanaM and a pure interpretation; `valid` = identical value or identical error |
| `Query.inputs` / `cursor` / `decode` / `run_eq` | QD | the serializer implements every primitive, including on empty / undersized accounts (growth padding) |
| `Update` (`target`, `read`, `compute`, `fields`, `event`), `run`, `eval`, `Safe`, `model`, `performs` (exact error), `enabled`, `verify`, `foreign`, `eval_ok`, tactics `svm_query_run` / `svm_query_ok` | QU | the generic Validates for the single-target checked-update shape |
| `serializeTx_data_byte_padded` | World | reads past `data.size` within `maxPermittedDataIncrease` return `byteArrayRead` (0) |
| `Aliased`, `pair`, `four`, `opcode`, `Rejects`, `.rollback`, `.checked` | SI (2bd33f1) | strict-parser alias rejection over arbitrary trailing accounts |

`CheckedDispatch`, `CertifiedAdmissibility`, `Compiler/*`, `RecordAction` and `HandlerGuard` are not touched.

## 3. Verdict and asks (all fit #232 / #229 / #220 / #169; no new issue)

- **#232 ask 1 (generic `Validates`): met for both insurance queue ops.** RequestWithdraw is generated from one checked
  update and validated by `Query.Update.verify`. The generator covers multi-account reads, a liveness branch and a
  computed, overflow-checked cap. It does not cover CPI / lamport / multi-account writes, so every other handler is
  still hand-validated.
- ask 2 (retire duplicates): improved. `validate_request` / `request_exec` are deleted. `ins_buf_request_withdraw_exists`
  now takes its forward run from `request_verified`. The `ExitStep` route and the contract route both remain.
- ask 3 (ELF lift): `request_checked` and `alias_checked` were added; still conditional on G6 (#169).
- ask 4 (trace): unchanged from REVIEW-d1a497b. `request_safe` now covers dead markets, but `GlobalSafe` is MID and
  there is no `LedgerTrace` composition.
- REVIEW-483c8ae ask 4 (aliased keys in Validates): **met** for opcodes 4 and 5 (`alias_error` / `alias_rollback`).
- REVIEW-5ba449b ask 3 (total opcode-4 contract with cap-0 branch): **met** on the fixed 4-meta shape.

Asks, in order of leverage:

1. **(#232 ask 1) Extend `Query.Update` to CPI handlers.** Insurance Deposit / Withdraw / CloseReceipt and the Core
   handlers need a CPI-carrying or lamport-moving update shape.
2. **(#169 / G6) Concrete `CheckedArtifact` + `CheckedCursorRuntimeObligations`** so `request_checked` /
   `cancel_checked` / `alias_checked` become unconditional.
3. **(#229) Carry `insuranceView` across the history** and derive `GlobalSafe` from `start` (REVIEW-d1a497b ask 1).
4. **(#232) Generalize the queue-op metas.** Make `request_verified` / `ins_buf_{request_withdraw,cancel}_exists` hold
   for any `ms` whose first 4 (or 2) keys are the roles, with arbitrary writable / signer flags and trailing accounts
   (like `cancel_record`). This is the gate for restoring the 3 rows in §1c, and it covers the owner-is-fee-payer
   transaction. Also expose the exact error code (`Performs`) in the public contract.

**Distinct-finding check.** No user-money flow gap was found. The program is unchanged by unfolding and by the pin, and
every retired RequestWithdraw statement is equal-or-stronger. No new issue.

**#232 status:** ask 1 is met for RequestWithdraw (and CancelWithdraw) via generic `Query.Update.verify`. Aliased-key
rejection and the closed-market zero-cap request are now covered. Asks 3 and 4 remain open (G6; `LedgerTrace`
composition). No row restored (fixed-meta shape, §1c); 546 WEAKER.

## Files

- `proof-ledger/REVIEW-40245d6.md` (this file; it covers d46f3a6 and 40245d6).
- `proof-ledger/make_replacements.py`: new section `d1a497b..40245d6`, which re-reviews the 7 rows in §1a (verdicts
  kept) and narrows the reasons of the 3 rows in §1c (still WEAKER).
- `proof-ledger/replacements.tsv`: regenerated, with pins at 40245d6. No verdict changes; only reasons and pins differ.
