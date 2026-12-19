# Proof-ledger review: 4255f5c → b07c020 (lean-svm 5196e53, unchanged)

One upstream commit: **b07c020** "Verify(Insurance): unfold withdraw_enabled (instant+delayed), linked_paid_exact, and nits".

- **Files (7, +474 / −63):** `InsuranceContract.lean` (+385), `PromiseCoreDebitFwd.lean` (+44 / −12), `AbstractInsuranceSpecs.lean`
  (−15: local `satAdd64_toNat` deleted, uses `PromiseInsBufDelayedExitFwd.satAdd64_toNat`), `PromiseInsBufWithdrawFwd.lean`
  (docstring), PROOFS / INVARIANTS / README (anchors + new prose).
- **Proof-only: confirmed.** No file under `Percolator/` outside `Verify/` changed, and neither the lake pin nor
  `TypedCertifiedInsuranceModule`'s ELF pin moved.
- **ELF:** our autobuild of b07c020 (`build-tree/bc2a0c6/elf-b07c020-strict.log`, 08:59Z, `--certify-strict`, all four
  certs CERTIFIED) reproduced **29,352 B `d7bb33e1…bca4`**, byte-identical to 4255f5c.

```
LEDGER b07c020:  20 same, 0 changed, 0 missing-unreviewed, 202 replaced-ok, 538 replaced-WEAKER  (clean, no re-pin)
```

Date: 2026-12-19. Read-only `git show` / `git diff` in `build-tree/read-bec5e1c`, plus the ledger checker. This review compiled no Lean.

**Proofs are not compile-confirmed yet.** `build-tree/bc2a0c6/` has no `proofs-b07c020.log` and no `PROOF-EXIT` line.
Until that run passes, two things are unchecked:
- the new import edge `AbstractInsuranceSpecs` → `InsuranceContract`;
- `linked_paid_exact`'s reuse of `dispatch_paid`'s `staged` / `amount` as `debitStaged` / `calleeIx + 1`.

No ledger restore depends on the build, because there are none.

## Result

| Question | Answer |
|---|---|
| Program | **No change.** Verify + docs only |
| `withdraw_enabled` | An exact unfolded iff, but for **`CpiUpdate2.localModel` enabledness** (= `∃ r, eval = .ok r`). That is a model-level fact on the pre-state `Chain`, not tx success. **It does not close #228 gap 1** |
| `linked_paid_exact` | Same premises as `linked_paid`, with a stronger conclusion (exact Core debits + SPL vault/dest balance). Callee-level, mid-run premises, **no caller other than `linked_paid`**. Partial progress on gap 3 at callee level only |
| `after_ok` / `verify_cpi` | **Still unused and not assumed** (`git grep` in `Percolator/` finds no hits for `verify_cpi\|after_ok\|after_req\|ledger_cpi\|protects_cpi`) |
| Ledger | Clean at b07c020. **0 moved, 0 restored, 0 weakened.** Replacement files unchanged |
| Weakening | None. `linked_paid`'s statement is byte-identical; it is now a corollary of `linked_paid_exact` |
| LOC | Verify **45,317 → 45,721 (+404)** (+430 / −26) |

## 1. New theorems (Q1)

All of them are in `InsuranceContract.lean` (namespace `PromiseInsBufDelayedExitFwd`, section `WithdrawEval`) unless noted.

| Theorem | Premises | Conclusion | Level |
|---|---|---|---|
| `withdraw_payout_instant` (:777) | `(poolOf c pool).delay = 0` | `withdrawPayout = withdrawLivePayout` | Definitional lemma on the new defs (`withdrawCapLimit = u64::MAX` on instant pools) |
| `withdraw_eval_ok_iff` (:1024) | `StrictInput.Prefix 10 c wm sg ix pid` (pre-state / tx shape) | `(withdrawAction kind).eval wargs c.slot = .ok r` ↔ a 25-conjunct list on `c` and `ix`, and `r` = the `withdrawReadOf` / `withdrawPlanOf` / pool / receipt words | Query model over the pre-state `Chain` |
| `withdraw_enabled` (:1083) | `Prefix 10` | `(withdrawLocalContract …).Enabled (fun _ _ => False) … ↔` the same 25 conjuncts | `CpiUpdate2.localModel` (the local writes before the CPI) |
| `linked_paid_exact` (`PromiseCoreDebitFwd:304`) | As `linked_paid`: marshalled callee state `s` (`marshal`), `Checks s`, `Payment s`, `CpiPolicyAgave`, registry / key / no-reentry. All mid-run | `linked_paid`'s conclusion ∧ `MemStackOr (debitStaged s) t (transferBalanceWrites vault dest)` ∧ `splBalance t vault = splBalance stg vault − amt` ∧ `splBalance t dest = splBalance stg dest + amt` | Core callee inside `linkedCore` (not dispatch, not tx) |
| `linked_paid` (:349) | Unchanged | Unchanged | Now a projection of `_exact` |

**The 25 conjuncts.**
- Shape and keys: ix ≥ 9, pool ≠ receipt, writability, the owner signs, owner / size / magic of the pool and the receipt,
  and `core` / `dex` / `mkt` / `mint` bound to the pool fields.
- Shares: `0 < req ≤ shares ≤ totalShares`, `0 < totalShares`.
- Cooldown gate.
- `delay > 0 → 0 < pending ∧ req ≤ pending ∧ unlock ≤ slot`. **On instant pools nothing is queued.**
- `minPayout ≤ withdrawPayout`.
- `0 < payout →` dex / mkt / dest / vault are writable and the token program is SPL or Token-2022.

**What it is.** A genuine improvement. It is the unfolded `close_enabled`-style iff that REVIEW-677ca71 / 032604b asked
for, it covers instant and delayed pools, and it has no `Inv` premise and no mid-run premise.

**What it is not (gap 1).** For payout > 0 the real tx runs `localModel` and then a Core CPI. Linking the local model to
`dispatch` / `executeChainTxn…` on the paying path needs `CpiUpdate2.verify_cpi`, which is not instantiated.
- So for an instant pool with payout > 0, "enabled" does not imply that the tx succeeds, or that the user gets paid.
- The iff has no Core-side conditions (`dex.total`, `dex.vaultBalance`, the SPL vault balance), so read as a statement
  about tx success it would overstate. Payout ≤ mkt cash already follows from the formula.
- The forward payment theorems (`linked_withdraw_of_ledger` / `Entry.queued`) still require `delay > 0`.

**Other gaps.**
- **Zero path:** combined with `withdraw_zero_refines` (`Validates`), this gives an unfolded tx-level success iff for
  payout = 0, but that composition is not stated.
- **Gap 3:** `linked_paid_exact` exposes the vault `− amt` / dest `+ amt` that `dispatch_paid` already proved. `invoke`
  (:399) still calls `linked_paid` and drops it, so `linked_withdraw_of_ledger` and the tx level do not conclude the
  vault debit. **Gap 3 is still open at the user level.**
- **Gaps 4-6:** untouched.
- **PROOFS:1624-1626:** describes `linked_paid_exact` as "for positive-payout `CpiUpdate2.verify_cpi` instantiation".
  That is preparation only; no instantiation exists yet.

## 2. Ledger (Q2)

`LEAN_REPO=build-tree/read-bec5e1c scripts/proof-ledger-check.sh origin/main` reports **20 same, 0 changed, 0 missing-unreviewed, 202 ok,
538 WEAKER**, so no pinned fingerprint moved.
- **`linked_paid`:** its statement is unchanged.
- **New theorems:** none is pinned.
- **No restores.** I scanned every insurance / buffer withdraw WEAKER row in `replacements.tsv`, reading the full
  reasons. None states a loss that model-level enabledness covers:
  - **The 10 payment rows** (`certified_insuranceModule_withdraw_{buffer,insurance}_payment_exists`,
    `handleWithdraw{,K,Buffer,Insurance}_end_to_end`, `handleWithdrawK_payment_exists`, `ins_withdraw_dispatch_end_to_end`,
    `insurance_withdraw_{buffer,insurance}_payment_exists`) lost forward payment existence and the vault debit at
    dispatch / entrypoint / ELF level (the e0db2ac residual, gaps 1 and 3-6).
  - **The ca1d7ab S01 rows** (`handleWithdrawK_exists`, `handleWithdrawK_legacy9_minPayout_zero`,
    `compiled_{insurance,buffer}_withdraw_exact_share_burn`, `insModule_withdraw_share_burn`,
    `combinedInsStep_withdrawal_obstruction`, the share-ledger trace and delayed / buffer exit rows) lost compiled
    forward dispatch existence or handler-level effects. `withdraw_eval_ok_iff` is a `Query` eval fact. It reaches
    dispatch only through the zero and error paths, which were already reviewed.
- **Files:** `make_replacements.py` and `replacements.tsv` are not modified.

## 3. PromiseCoreDebitFwd (Q3)

- **New `debitStaged`:** the callee state after the three Core subtracts (`mkt.cash`, `dex.total`, `dex.vaultBalance`),
  by `amt = ix[1..9]`.
- **Rename and extension:** `linked_paid` became `linked_paid_exact`, keeping the same binder list and appending three
  conjuncts. These are the `frame` / `debit` / `credit` that `dispatch_paid` returns and the old proof discarded (`_`).
- **Re-added `linked_paid`:** with the old statement verbatim, proved by projection.
- **No premise added, no conclusion dropped**, so there is no weakening. `splBalance : SvmState → AccountView → UInt64`
  (lean-svm `Verify/Memory.lean:90`), so the `−` is wrapping. It is exact because of `Payment.accounts` (the transfer
  inputs bound the balance), as in `dispatch_paid`.

## 4. Size

+404 lines against the soft cap. The 25-conjunct list is written out in full in both `withdraw_eval_ok_iff` and
`withdraw_enabled`, and most of it again in `withdraw_query_eval_iff`. One named `Prop` (e.g. `WithdrawEnabled c …`)
would remove about 60 duplicated lines. The `h1…h25` destructure / rebuild in `withdraw_enabled` would also go.

## 5. Suggested comments

### #228

> b07c020: `withdraw_enabled` / `withdraw_eval_ok_iff` (`InsuranceContract.lean:1083/1024`) give the unfolded Op 2
> enabledness iff for instant and delayed pools (Prefix 10 only, pre-state), as asked after 677ca71.
>
> Gap 1 is **not** closed: this is `CpiUpdate2.localModel` enabledness (`∃ r, eval = .ok r`), and for payout > 0 nothing
> ties it to dispatch/tx success, because `verify_cpi` is still not instantiated (`after_ok` neither discharged nor
> assumed). The forward payment theorems still need `delay > 0`.
>
> `linked_paid_exact` exposes the callee-level vault `− amt` / dest `+ amt` (gap 3), but `invoke` still uses
> `linked_paid` and drops it, so `linked_withdraw_of_ledger` does not conclude the vault debit.
>
> Gaps 1, 3-6 are open, and the 10 payment rows stay WEAKER. Our ELF rebuild is byte-identical (29,352 B `d7bb33e1…`).
> The proofs are not compile-confirmed on our side yet. Small ask: state the zero-path composition
> `withdraw_zero_refines` + `withdraw_enabled`, which gives an unfolded tx-level success iff for payout = 0.
>
> (Review: percolator-cli proof-ledger/REVIEW-b07c020.md.)

### #232

> b07c020 is proof-only. The paying path is still not on `CpiUpdate2.verify_cpi`. `linked_paid_exact` + `debitStaged`
> look like the callee half of `after_req` / `after_ok`, but there is no instance yet. `satAdd64_toNat` dedup: done.

## Files

- `proof-ledger/REVIEW-b07c020.md` (this file). No ledger file changes (the checker is clean).
