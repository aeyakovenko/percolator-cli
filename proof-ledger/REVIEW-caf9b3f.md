# Proof-ledger review: ae05eee → caf9b3f (lean-svm 5196e53, unchanged)

Two upstream commits since our last review:
- **42fd853** "WithdrawEnabled, Distinct10, withdraw_checked_settled, Nat credit & hCoreTok cleanup". It has no review
  of its own; this one covers it for the ledger.
- **caf9b3f** "verify(#232,#239): WithdrawBase, Core Op 9/25 Contract, InsExitStep/LedgerTrace lifecycle".

What changed in caf9b3f:
- **Files:** `PromiseCoreDebitFwd` +1,014, `PromiseInsBufWithdrawCpi` +936 / −75, `InsuranceContract` +15 / −8, plus
  docs.
- **Proof-only:** nothing outside `Percolator/Verify/` + docs changed, and the manifest is untouched.
- **Imports:** the new lean-svm imports (`HandlerCpiValidate`, `CpiCommitted`) and
  `splTokenTransferV1_ok_iff_splTransfer` (HCV:325) exist at the pin. No `sorry` / `axiom` / `native_decide`.

Build status:
- **Gates cleared:** `proofs-ae05eee.log` and `proofs-42fd853.log` both end `PROOF-EXIT=0`. The 42fd853 ELF has
  insurance_module `d7bb33e1…` (unchanged).
- **caf9b3f has no autobuild yet.** Its ELF is unchanged by source only, and **everything below is compile-gated on
  `proofs-caf9b3f`.**

```
LEDGER caf9b3f before: 20 same, 0 changed, 10 missing-unreviewed, 202 ok, 528 WEAKER
LEDGER caf9b3f after:  20 same, 0 changed,  0 missing-unreviewed, 212 ok, 528 WEAKER   (10 re-pinned, 0 weakened)
```

Date: 2026-12-19. Method: read-only `git show` / `git diff`, plus the checker and its selftest (pass). No Lean
compiled.

## Result

| Q | Answer |
|---|---|
| 1 Core Op 9/25 Contract | **Proved, not assumed:** `linked_core_debit_realizes_contract` (CDF:934). It is a one-way refinement under **mid-run** callee-memory premises (`Checks` + `Payment`). It has **no consumer**, and `CoreRely` is untouched (§1) |
| 2 Lifecycle | `cancel_request_withdraw_close_trace` (Cpi:4577), tx level (source dispatch, not ELF). Gap 5 is **narrowed**: `LedgerFunds` and the ticket at maturity are now derived, but `WithdrawBase cMature` is re-assumed. **Gap 6 is open** (`CoreLedger` is still a premise). Paid Op 2 is **not** a `LedgerTrace` step (§2) |
| 3 WithdrawBase | 21-field bundle with exactly the old curried premises. It removes the 5th copy (−~25 lines) and is equivalent. `delayed_settlement_of_ledger` ae05eee → caf9b3f is **equal-or-stronger** (§3) |
| 4 Program / ELF | No change (source) |
| 5 Ledger | 10 rows re-pinned, verdicts unchanged. `withdraw_cpi_settled` is **strictly stronger** since 42fd853 |
| LOC | Verify **48,512 → 50,497 (+1,985)**: 42fd853 +70, caf9b3f +1,915. About 1K of it is non-generic or duplicated bulk (§4) |

## 1. Core Op 9/25 Contract (Q1)

- **The Contract.** `coreDebitContract` (CDF:425) is `words mkt [cash − amt] ; words dex [total − amt, vaultBalance −
  amt] ; invoke coreSplScope (splTransfer …)`. `coreWithdrawBody = coreDebitContract` by `rfl` (Cpi:79), and the same
  holds for the scope (Cpi:75).
- **The realization** (`linked_core_debit_realizes_contract`) shows that `linkedCore … = (0, commitCpiCalleeWritable mem inv t)`
  with `readChainAcctFromSlot t {dex, mkt, vault, dst} = ct.apply db _`. It also gives `ct.Enabled` and real
  `CPI.splTokenTransferV1 … = .ok` (via HCV:325, which also covers caveat 2 for this use), plus `Foreign` for owners ∉
  {pid, SPL}.
- **Premises: mid-run, not pre-state.**
  - CPI plumbing: `res`, `unique`, `marshal`, `policy`, `safe`, `priv`, `registered`, `width = 9`, `tag`.
  - Core guards on the marshalled callee input `s`: `Checks s views (bucket k)` (valid input, distinct / writable
    slots, owner, size, magic, authority, mint / vault binding, `0 < amt ≤ cash, total, vaultBalance`) and `Payment`
    (`TransferInputsGeneral`, PDA derivation, off-curve).
  - Slot ↔ `db` encodings (`hEnc*`), SPL init / mint / authority, `amt ≤ vault`, and no overflow on dst.
- **One-directional.** The Contract has no `require`; its `words` use wrapping `−`. Its `Enabled` reduces to SPL success
  (`coreDebitContract_enabled_iff_splTransfer`). So it says "**if** Core's guards hold, Core = Contract". It does
  **not** characterise when Core rejects. Core's rejection set lives in `Checks`, not in the Contract.
- **No consumer, and no change to the CPI theorems.**
  - `withdraw_cpi_settled`'s statement did not change in caf9b3f.
  - It has already linked the real `Core.dispatch` since 0f6e98d: `withdraw_after_run` derives `Checks` / `Payment`
    from pre-state (Cpi:~931), and `withdraw_cpi_writeback` goes via `linked_paid_exact`.
  - So ef1d4c6 caveat 3 was **already** discharged for Op 2 through that path. This commit adds a *named* Core-side
    Contract next to it and does not route anything through it.
  - The only uses are the two `rfl` bridges.
- **`CoreRely` is untouched.** `Promise6ProgCompiledRefinement` / `Promise6ProgRg` still assume `CoreRely` for the 5
  CPI companions (`progAdm`, #220 Stage 2). The "zero `CoreRely`" claim is accurate only for the insurance Op 2 path,
  as before.
- **The HCV `TwoLevelCpiWitness` pass-through witness (lean-svm) is unchanged.** It is still an SDK fixture.

## 2. InsExitStep / InsExitTrace lifecycle (Q2)

- **`InsExitStep` (Cpi:3905): 6 constructors over `Chain`.**
  - `cancel` / `request`: an `ExitStep` on a `LocalTxSetup`.
  - `tick`: slot advance, monotone.
  - `withdrawZero`: `Prefix 10`, plus payout = 0 on every ok eval.
  - `withdrawPaid`: `Prefix 10`, local `Enabled`, `0 < pay`, `CoreLedger`, `Registered`, `core ∈ linked`.
  - `close`: `Prefix 2`, tag 3.
- **Premises are carried in the constructors** (per-step, mid-trace). **`close` and `withdrawZero` carry no
  enabledness**, so membership in a trace does not mean the step succeeded. Success and effects come only from the
  composed theorems.
- **Generic results:**
  - `preserves_ledgerFunds` and `slot_mono` for both step and trace. This includes Op 4 / Op 5 `LedgerFunds`
    preservation (`exitStep_preserves_ledgerFunds`, private), which was the lemma the ae05eee #228 note asked for.
  - `toLedgerTrace` lifts every step **except `.withdrawPaid`** (`hNonPaid`) into `PromiseCoreCompiledBridge.LedgerTrace`
    as an external `.idle` record.
  - So **the money-moving Op 2 (the Core Op 9/25 CPI) is still not a `LedgerTrace` step.** Core's `w.Inv` is not
    composed across a paid insurance withdrawal.
- **`cancel_request_withdraw_close_trace` (Cpi:4577).**
  - Pre-state on `c`: `LocalTxSetup` ×2, `Funded` ×2, `signed`, `owner ∈ sg`, `R : RequestReady`, `LedgerFunds c`,
    `pid ≠ SPL`.
  - It derives `InsExitTrace [cancel, request, tick] c cMature`, `cMature = advanceSlot … unlock`, the ticket, and
    `LedgerFunds cMature`.
  - Then for every `Prefix 10` on `cMature`, given tag 2, **`WithdrawBase cMature`**, `ixW ≤ req`,
    **`ixW = shares` (full burn only)**, `0 < pay`, 4× writability, **`CoreLedger`**, `Registered` and `core ∈ linked`,
    it concludes the trace plus the 4 effects, the Nat credit, `LedgerFunds cPaid` and `Protects`.
  - Then for every `Prefix 2` close (shape / signer / no overflow), it concludes the trace, success, `receipt = none`,
    owner `+` full rent, and `LedgerFunds`.
- **Level:** chain tx (`executeChainTxn` on source dispatch), **not ELF.** The `checked` halves exist separately.
- **#228 gap 5: narrowed, not closed.**
  - Now derived: `LedgerFunds` at maturity, the ticket, and pending / unlock.
  - Still assumed on the post-wait chain: the 21 `WithdrawBase` facts. Pool / receipt owner, size, magic and binding
    are derivable from `R` + the request commit, as at ae05eee.
  - The story is forced: cancel first, then full burn. A plain request → wait → withdraw → close without the cancel,
    and partial burns, are not stated. `delayed_settlement_of_ledger` covers request → withdraw only, with no close.
- **#228 gap 6: open.** `CoreLedger (bundle10 SW)` is a premise of both the constructor and the theorem. It is not
  derived from `Inv`.
- **`reaped_market_withdraw_close_trace` (Cpi:4719)** re-wraps ae05eee's `reaped_market_burn_and_close` into both
  traces. `en1` is still assumed, so the queue step is still not composed for delay > 0 pools (the ae05eee #234 ask
  stands).

## 3. WithdrawBase and the `delayed_settlement_of_ledger` statement diff (Q3, key-exit watch)

`WithdrawBase` (IC:804) holds the 21 `WithdrawEnabled` fields other than `poolNeRec`, `reqLeShares`, `delayOk` and
`posPayoutGates`. `WithdrawEnabled extends WithdrawBase` with those 4. `withdraw_eval_ok_iff` only re-nests the tuple,
so the iff is unchanged.

**Exact `delayed_settlement_of_ledger` statement diff, ae05eee → caf9b3f** (token diff of `proof_ledger.py stmt`).
**Verdict: equal-or-stronger, so no issue.**

| Change | Commit | Effect |
|---|---|---|
| 21 curried premises (`9 ≤ ix.size` … `withdrawMinPayout ix ≤ pay`) → `WithdrawBase next wm sg ix pid …` | caf9b3f | **Equivalent.** The fields match 1:1 in the same forms (`poolSize` ≤, `core = pool.core`, `pay` = `withdrawPayout next …`). `ixReq ix ≤ ixReq request` and `0 < pay` stay curried |
| Premise `core ≠ splTokenProgId` removed | 42fd853 | stronger |
| Conjunct `(c'.acctOrEmpty dest).splAmount.toNat = (next…dest).splAmount.toNat + pay.toNat` added | 42fd853 | stronger |

The request half is byte-identical. `withdraw_cpi_settled` received the same two 42fd853 changes (`hCoreTok` dropped,
Nat credit added), so it is strictly stronger.

## 4. Ledger and size (Q5)

**Ledger re-pin:**
- Statements: `withdraw_cpi_settled` changed only as described in §3 (stronger). `withdraw_cpi_checked` has an
  identical statement and section context.
- Fingerprints: for both, `explain_tdeps` ae05eee → caf9b3f shows only `AccountDb: - -> 72118582a4bb`.
  `TypedChainComposition.AccountDb := Chain` is unchanged (:156). It became import-reachable through the new
  `PromiseCoreCompiledBridge` import, so this is a checker short-name artifact. Lean resolves the statement's
  `AccountDb` to `HandlerContract.AccountDb`, and only `(TypedWorld StepRec)` are opened.
- Result: re-pinned with the same verdict (`make_replacements.py` section "ae05eee..caf9b3f").

**Size: +1,915 for caf9b3f, moving away from the #239 / 40K goal (now about 10.5K over).**

| Block | Lines | Generic? |
|---|---|---|
| CDF Contract defs, `_foreign`, `_enabled_iff_splTransfer`, `_apply_effects` (410–680) | ~270 | Reusable. `apply_effects` is mechanical `words` / `patch` unfolding |
| CDF private byte helpers (`memReadBytes_get8`, `readU64_byte_eq`, `patch_byte_u64`, `readByteArray_patch_{,two_}u64_of_mem`, `disj_*`, `mem_writeU64_outside_u64`) (683–933) | ~250 | Generic SVM memory lemmas, so they belong in lean-svm |
| CDF `linked_core_debit_realizes_contract` (934–1423) | ~490 | **Non-generic bulk.** It re-derives byte for byte that `linked_paid_exact`'s `writeU64` staging equals `Contract.words … .apply`. A lean-svm "staged `writeU64` writes realise `Contract.words`" lemma (the `CpiWriteback.of_forwarded` family) would cut it to tens of lines, and it has no consumer |
| Cpi `InsExitOp/Step/Trace` + ledger / slot lemmas (3884–4110) | ~225 | Mostly fine. `commitTx_live` / `exitStep_single_acct_eq` are generic `commitTx` facts (lean-svm) |
| Cpi `toLedgerTrace` kit (4111–4253) | ~140 | OK |
| Cpi `patch_u32_disjoint`, `patch_u64_disj`, `patch_pk_disjoint`, `words_other_rec` (4254–4299) | ~45 | **Duplicates.** Now 2 copies of `patch_*_disjoint` (also DelayedExitFwd:757/804) and 3 of `words_other` (CDF:434, DEF:851, Cpi:4291) |
| Cpi `paid_withdraw_and_close_step` (private, 4300–4566) | ~267 | **Mostly bulk.** It unfolds `withdrawFullContract` / `localModel` to recover receipt shares / lamports after commit. A generic "`Contract.apply` at a key touched only by `words k`" projection would remove most of it |
| Cpi lifecycle + reaped wrappers (4567–4780) | ~215 | OK |
| WithdrawBase rebundle | −~25 | saving |

About **1,000 lines are removable** with the #239 abstractions plus moving helpers to lean-svm: the realization
proof's ~490, the ~250 helpers, most of the ~267, and the ~45 duplicates. The 0f6e98d / ae05eee asks
(`CpiWriteback.of_forwarded` ~1.5–1.9K, distinct-key bundle) are still open.

## 5. Suggested comments

### #232

> caf9b3f adds `coreDebitContract` (Core Op 9/25 as a `Contract`) and `linked_core_debit_realizes_contract`
> (PromiseCoreDebitFwd:934). This is a proved refinement: linked `Core.dispatch` commits `ct.apply` on dex / mkt /
> vault / dst, the nested SPL leg is tied to `splTokenTransferV1`, and foreign owners are protected. Caveats:
> 1. It is one-directional and mid-run. Core's guards are the premises `Checks` / `Payment` on the marshalled callee
>    memory. The Contract has no `require` (wrapping `−`), so `Enabled` does not describe when Core rejects.
> 2. Nothing consumes it. `withdraw_cpi_settled` has already linked real Core via `linked_paid_exact` since 0f6e98d and
>    still does. The only link is the `rfl` `coreWithdrawBody = coreDebitContract`.
> 3. `CoreRely` remains on the 5 CPI companions (`Promise6ProgCompiledRefinement`).
>
> Lifecycle: `InsExitStep` / `InsExitTrace` now give Op 2 and Op 3 a consumer. `cancel_request_withdraw_close_trace`
> composes cancel → request → tick → withdraw → close at tx level, with `LedgerFunds` end to end. Remaining gaps:
> - paid Op 2 is excluded from `toLedgerTrace`, so Core's `Inv` is not composed across a paid withdrawal;
> - only the full-burn story with a cancel first is stated;
> - there is no ELF composition.
>
> Size: +1,915 lines. About 500 of them re-derive `linked_paid_exact`'s writes as `Contract.words` byte by byte. A
> lean-svm "staged writes realise words" lemma would remove most of that.

### #228

> caf9b3f narrows gap 5. `cancel_request_withdraw_close_trace` now derives `LedgerFunds` and the ticket at maturity
> from the request-time chain (Op 4 / Op 5 `LedgerFunds` preservation is proved). It still re-assumes `WithdrawBase` (21
> pool / receipt facts) on the post-wait chain instead of deriving them from `RequestReady` + the request commit. Gap 6 is
> unchanged: `CoreLedger` is a premise of both `InsExitStep.withdrawPaid` and the composed theorem, not derived from
> `Inv`. Token-2022 is still open.

### #239

> 42fd853 + caf9b3f: `WithdrawBase` removes the 5th spelled-out copy of the enabled list. `delayed_settlement_of_ledger`
> is equivalent plus stronger (`hCoreTok` dropped, Nat credit added), so our ledger re-pins with no losses
> (212 ok / 528 WEAKER). But Verify grew +1,985 to 50,497. The new bulk:
> - `linked_core_debit_realizes_contract`: about 490 lines re-deriving staged writes as `Contract.words`;
> - about 250 lines of generic byte lemmas;
> - the 267-line `paid_withdraw_and_close_step`, a commit projection done by unfolding;
> - re-duplicated `patch_*_disjoint` / `words_other` (2–3 copies each).
>
> About 1K could go with `CpiWriteback.of_forwarded`-style lemmas in lean-svm.

## Files

- `proof-ledger/REVIEW-caf9b3f.md` (this file).
- `proof-ledger/make_replacements.py`: new section "ae05eee..caf9b3f" (10 re-pins, verdicts unchanged).
- `proof-ledger/replacements.tsv`: regenerated at caf9b3f.
