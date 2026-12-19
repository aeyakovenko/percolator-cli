# Proof-ledger review: 4e85373 → a148dd5 (lean-svm 5430cfc, unchanged)

One upstream commit, **a148dd5** "Migrate PercolatorVault Ops 7 & 8 onto Query and verify dispatch/bounds (P21 H1, #203/#232)".
- **Program change:** `handleRequestVaultAmmExit` / `handleCancelVaultAmmExit` are now `runVaultAmmExit {requestAmmExitQuery | cancelAmmExitQuery} {3|4}`, built over a shared `ammExitBaseQuery` (PercolatorVault −11 LOC).
- **Verify change:** `PromiseVaultDelayedExitFwd` +198 / −0, appended after :1035.
- **ELF:** our autobuild `bc2a0c6` at a148dd5 (`elf-a148dd5-strict.log`) **reproduces `percolator_vault.so` byte-identical: 72,992 B `0030eca5…`**, all 4 cert stages pass. All 8 ELF hashes in the log equal the 4e85373 build. ABI unchanged. No `sorry` / `axiom` / `native_decide`.
- **Verify LOC 51,969 → 52,167 (+198)**, matching ZTS P21 (soft cap 40K).
- **Method:** read-only `git show` / `git diff` and the checker. **Nothing compiled here; compile-gated on proofs-a148dd5.**

```
LEDGER a148dd5 before: 19 same, 0 changed, 9 missing-unreviewed, 210 ok, 522 WEAKER
LEDGER a148dd5 after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (9 re-pinned + op7/op8 rows pinned; no verdict changed)
```

| Q | Answer |
|---|---|
| 1 behaviour | **Identical in every case**, since the ELF is byte-identical. That covers single- and multi-fault codes and order, writes (none), the CPI (op 3/4, same accounts and bump), CU, and events (no log sites in the diff; `events.ts` needs no change). The source read agrees: the check sequence and `pubkeyEq` argument order are unchanged; `checkPvVault` is kept via `specialize … rfl`; and `Query.word` / `tag` / `byte` / `size` / `same` / `add` / `mulDiv` run as `loadU64` / `loadU32` / `loadU8` / `dataLen` / `pubkeyEq` / `checkedAdd64` / `mulDiv64` (Query.lean:173/200/306-331) |
| 2 theorems | **No existing statement changed; no weakening.** Unlike 0991e38's `WithdrawChecks`, nothing is bound existentially. The new statements are over `Query.inputs c ms sg ix pid (ammExitIndex h5)` from `LocalTxSetup`. They are additions only (§1) |
| 3 issues | #232: progress (2 more vault handlers on `Query`). #203: no LOC progress (+198). **#242 and #243 are untouched** (`PromiseVaultPayFwd` is not in the diff; both still OPEN) |
| 4 ledger | 9 stale pins re-pinned with stmt+ctx identical. Their fingerprints moved only through `PercolatorVault.dispatch` → the Ops 7/8 handlers. op7/op8 audit rows are now pinned to the new theorems, still WEAKER (§2) |

## 1. New theorems (PromiseVaultDelayedExitFwd.lean @a148dd5)
- **`ammExitBaseQuery_bounded`, `requestVaultAmmExit_bounded`, `cancelVaultAmmExit_bounded`:** SIMD-0460 read bounds on every branch.
- **`requestVaultAmmExit_sound` / `cancelVaultAmmExit_sound`:** eval-level acceptance gives `RequestAmmExitOk` (respectively `AmmExitAccountsOk ∧ pendSh = 0`), plus `bump = vault.pdaBump`.
- **`vault_{request,cancel}_amm_exit_dispatch`:** under `LocalTxSetup` + `5 ≤ ms.length` + tag, `dispatch` equals `match q.eval x | .error e => .err e | .ok bump => cpiVaultAmmExit … bump {3|4}`. This is an exact equation, so the error code is exact as well.
- **`vault_{request,cancel}_amm_exit_ok_sound`:** backward; a successful `dispatch` implies the guard.
- **Gaps (no regression, since no prior theorem covered these):**
  - There is no forward/existence theorem. The CPI is only a handoff: nothing proves the matcher Op 3/4 succeeds or what it does.
  - `runVaultAmmExit_eq_query` (private) is a per-handler, hand-rolled `bind_ok` chain over parse, cursors and nonDup×5. The same prefix is hand-rolled again in `vault_request_withdraw_exists` (:802-806); this is the pattern #232 asks to factor out.

## 2. op7/op8 audit rows (baseline 1fe22d9 TypedVaultAuditSpecs.lean:368/432)
- **op7:** `RequestAmmExitOk` carries every baseline conjunct (shares, pending, no-wrap cap, exact `pendVal` (by derivation: `pendSh ≤ totSh` and a non-wrapping cap), shortfall disjunction, key/owner/size/magic ties, ammCtx owner + writable), plus vault owner/size/magic. It now holds at `dispatch` level.
- **op8:** concludes `pendSh = 0` (Op 8 semantics since a5dd64b #189), which implies the baseline's left disjunct, plus the same ties.
- **Both stay WEAKER:** they take a `LocalTxSetup` premise (all keys distinct), where the baseline held for any input with `8 ≤ stackSp`, and they stop at the CPI handoff. They are pinned so that drift trips the checker.

## 3. Suggested #232 comment
a148dd5 reviewed. Ops 7/8 now run on `Query`, and our autobuild reproduces `percolator_vault.so` byte-identical (72,992 B `0030eca5`), so behaviour is unchanged in every case. The new `*_bounded` / `*_sound` / `*_dispatch` / `*_ok_sound` add to the existing theorems without weakening any of them: they are stated over `Query.inputs` from `LocalTxSetup`, with no existential reads or plans. Two notes:
(1) `runVaultAmmExit_eq_query` is another hand-written per-handler `bind_ok` bridge (parse, cursors, nonDup×5, `q.valid`). A generic lean-svm lemma of the form "`n`-account prefix + nonDup + `Query.run` ⇒ `dispatch = match q.eval …`" would retire it, and the same prefix hand-rolled in `vault_request_withdraw_exists` (:802-806).
(2) There is no forward theorem for Op 7/8, and the matcher CPI is unverified.
Verify is +198 (52,167), so this is no help for #203. #242 / #243 (full exit; `VaultClockWitness` / `CollatFreshFor`) are untouched.

No new issue: no distinct weakening found.

Files: this review; `proof-ledger/make_replacements.py` (section "4e85373..a148dd5"); `replacements.tsv` regenerated at a148dd5.
