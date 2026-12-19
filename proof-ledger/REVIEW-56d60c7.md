# Proof-ledger review: a148dd5 → 56d60c7 (lean-svm 5430cfc, unchanged)

One upstream commit, **56d60c7** "Verify: pin CollatFreshFor + discharge VaultClockWitness via VaultClockReady (Closes #243)" (#243 now CLOSED).
**Only Verify and docs changed** (`PromiseVaultPayFwd` +1,840/−322 → 4,515 lines, `PromiseCoreDebitFwd` +90/−175, `TypedVaultCpiForward` ±2), so **every ELF is unchanged** (the commit's 12/12 byte-identical claim is not reproduced here). No `sorry` / `axiom` / `native_decide`.
Verify LOC **52,167 → 53,600 (+1,433)** (soft cap 40K). Method: read-only `git show` / `git diff` and the checker. **Nothing compiled here; compile-gated on proofs-56d60c7.**

```
LEDGER 56d60c7 before: 19 same, 0 changed, 7 missing-unreviewed, 212 ok, 522 WEAKER   (stale pins: settled / checked / delayed moved)
LEDGER 56d60c7 after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (7 vault exit rows re-pinned, still WEAKER)
```

| Q | Answer |
|---|---|
| 1 #243 | **The letter of both asks and the done-criterion is met.** The issue's stated user impact is **not**: no chain inhabits the whole premise set of `settled` with an active leg, because `VaultClockReady` is idle-only (§1). The open-leg exit moved from *vacuous* (a148dd5) to *explicitly excluded* |
| 2 #242 | **Untouched, still OPEN.** `hPartial : ixReq ix < receipt.shares` is still on validates/settled/checked/delayed (:3712 / :4008 / :4222 / :4475). There is no full-burn / `pvCloseReceipt` forward theorem. ZTS lists it next (P23) |
| 3 ledger | All 7 rows re-pinned to the moved `settled` / `checked` / `delayed_settlement_of_ledger` (plus the unchanged `zero_checked`). **None restored:** no coverage is lost in substance vs a148dd5 (its clock witness was never constructible), but each is still WEAKER than the 1fe22d9 open-leg baseline (`make_replacements.py` section "a148dd5..56d60c7") |
| 4 ELF | Unchanged: no `.lean` file outside `Verify/` was touched |

## 1. #243 findings (PromiseVaultPayFwd.lean @56d60c7)
- **Fixed: the clock premise is now pre-state, not renamed.** `VaultClockReady` (:1608) is pure chain data, with no `SvmState` / `TxExecState` field. `withdrawClock_of_ready` (:1996) proves the clock read, `loadFreshPvNav` and the spot scan from it. The `¬en` branch uses `withdrawClock_slot_of_ok`.
- **Fixed: `CollatFreshFor` (:544) is now pinned.** It fixes `cs.slot = c.slot`, `vs.length = 7 + m`, no duplicates, the Core program key, and the pfl and trailing `accKey` / `AccountImage`.
  - `collatFresh_of_open` (:1140) derives it from the per-leg pre-state `OpenCoreLegFresh` (:567).
  - `collatFresh_open_witness` (:1337) is a real concrete chain: m = 1, leg 0 active long, refreshed at slot 42 = `c.slot`, plus a fresh market.
- **Still open: the clock premise is idle-only, so the open witness never reaches `settled`.**
  - `VaultClockReady` requires `totalImZero` and `idleLegs` (all 8 leg `active` bytes = 0). Its only builder is `VaultClockReady.of_idle` (:1617), which is the anonymous constructor.
  - The witness's own leg 0 has `active = 1`, so it **refutes** `VaultClockReady`. It witnesses `CollatFreshFor` alone, never the premise set of validates / settled / checked / delayed.
  - That premise set is therefore inhabited only when the portfolio has **no active leg**. In that case `m > 0` just means extra trailing markets, and `collatFresh_of_open` is redundant with `collatFresh_of_idle`.
  - More evidence of the narrowing: with `totalIm = 0`, the right disjunct of `pflExitGate` and the `else` branch of `mktCountEq` are dead.
  - Active **flat** legs (which carry unclaimed `posPnl`, and which `scanPvPflPosPnlLoop` handles; PercolatorVault.lean:723) are also excluded. `legActive` is defined at PromiseVaultDelayedExitFwd.lean:163.
- **Docs overclaim.** The docstrings at :3707 and :3990, the README and INVARIANTS say "covers BOTH idle (m = 0) and open (0 < m ≤ 8) portfolios". PROOFS.md is accurate: "discharged for idle portfolios".
- **User-flow impact:** whenever the vault portfolio has an active leg, an LP's paying exit has no forward theorem. This is exactly the impact #243 reported.
- **What is not a regression:**
  - The signatures only swap `clk` → `clkReady`; validates/checked add stack `room` / `align`.
  - `WithdrawSettled` (:3943) keeps every a148dd5 conjunct and adds the Nat-exact Core debits.
  - The dropped `PromiseCoreDebitFwd.linked_paid` was a projection of `linked_paid_exact`. Only a stale docstring mention remains (:382), and it is not in the ledger.

## 2. Suggested #243 comment (residual; reopen or follow-up, user's choice)
56d60c7 reviewed at statement level (not compiled here). Both asks are met: `VaultClockReady` is pure pre-state data, and `CollatFreshFor` is pinned (`cs.slot = c.slot`, `vs.length = 7 + m`, trailing images) with a genuine m = 1 open-leg witness. The user impact in the issue body (an LP withdrawing from a vault with open positions) remains:
- `VaultClockReady.idleLegs` (PromiseVaultPayFwd.lean:1613) requires all 8 leg `active` bytes to be 0, and `of_idle` is its only builder. `collatFresh_open_witness` has leg 0 `active = 1`, so it refutes `VaultClockReady` and can never instantiate `withdrawVault_cpi_settled` / `_checked` / `delayed_settlement_of_ledger`.
- Vault exit with open (or active-flat) legs is therefore still uncovered: it was vacuous before, and is now excluded. The docstrings at :3707 and :3990 and the README's "open 0 < m ≤ 8" overclaim.
- Ask: an open-leg `VaultClockReady` (from `OpenCoreLegFresh` plus the NAV and spot-alignment pre-state facts), and a witness that inhabits the **whole** premise set of `settled` with at least one active non-flat leg. This could be a reopen or a follow-up titled "[proof gap] 56d60c7: VaultClockReady is idle-only, so vault paying exit with open legs has no forward theorem".

#242: no change (`hPartial` everywhere). No new issue: the open-leg gap is #243 (2) relocated into the clock premise.

Files: this review; `proof-ledger/make_replacements.py` (section "a148dd5..56d60c7"); `replacements.tsv` regenerated at 56d60c7.
