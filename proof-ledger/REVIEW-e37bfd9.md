# Proof-ledger review: 74c779d → e37bfd9 (lean-svm 5430cfc, unchanged)

One upstream commit: **e37bfd9** "Migrate PercolatorVault Ops 5/6 onto Query.Update2, recertify ELF, add ZTS log
(#232/#203/#230)".

What changed:
- **Program source:** `Percolator/PercolatorVault.lean` +269 lines touched. Op 5 `handleRequestWithdrawVault` and
  Op 6 `handleCancelWithdrawVault` are rebuilt on `LeanSVM.Verify.Query.Update2`.
- **Verify:** 5 files, +335 / −291.
- **Pins:** `percolator_vault.so` 69,264 B `348d43ad…` → **70,640 B `3e79c6b2…`** (+1,376 B). Other ELFs, the lake
  manifest and the instruction ABI are unchanged.
- **Other:** new `ZTS.md` and `.agents/skills/zts/SKILL.md`, plus doc anchors. No `sorry` / `axiom` /
  `native_decide` added.

```
LEDGER e37bfd9 before: 19 same, 0 changed, 3 missing-unreviewed, 210 ok, 528 WEAKER
LEDGER e37bfd9 after:  19 same, 0 changed, 0 missing-unreviewed, 213 ok, 528 WEAKER   (3 re-pinned, 0 weakened)
```

Date: 2026-12-19. Method: read-only `git show` / `git diff`, the checker, and an indexer statement diff
74c779d → e37bfd9 (statements, section context and `explain_tdeps`), and our autobuild ELF at e37bfd9.
**No proofs were compiled here.** Proofs are compile-gated on `proofs-e37bfd9`.

**ELF:** autobuild `bc2a0c6/src/build/percolator_vault.so` @e37bfd9 (13:48Z) is **70,640 B `3e79c6b2…`**, the same
as the new pin.
- No copy of the old 69,264 B `348d43ad` ELF was kept, so a full objdump diff is not possible.
- `llvm-objdump -d` shows exactly **2 `sol_log_64_` call sites** (hash 1546269048 = 0x5C2A3178). The 74c779d vault
  source had no `log64`, so these are the two new events.
- The added `+` lines contain no `sorry` / `axiom` / `native_decide` / `admit` (grep).

## Result

| Q | Answer |
|---|---|
| 1 Ops 5/6 behaviour | Op 5 = RequestWithdrawVault, Op 6 = CancelWithdrawVault. **For a tx with one fault (or none), codes and writes are the same.** Three things differ: the first error reported when a tx has **two or more faults**, **new `log64` events 65 / 66** (the 2 syscall sites are visible in the rebuilt ELF), and **+1,376 B** of ELF. The rebuilt ELF matches the pin `3e79c6b2`. The instruction / account ABI is unchanged |
| 2 Theorems | **No theorem statement changed** (indexer: only defs moved). New: `requestWithdrawVault_{bounded,safe}`, `cancelWithdrawVault_{bounded,safe}` (Update2 `Bounded` / `Safe`). `vault_request_withdraw_exists`, `vault_cancel_withdraw_exists` and `vault_cancel_and_rerequest_exists` keep the same premises. **No weakening.** #230: **no progress** (the open premises are all on the payout ops). #203: small structural progress, with **no LOC reduction** |
| 3 Ledger | 3 rows re-pinned with verdicts unchanged → 213 ok / 528 WEAKER. Verify **48,424 → 48,468 (+44)** |
| 4 ZTS | A process log and agent skill (§4). No proof or program content |
| 5 AnTT | `Vault/Module.antt` (identical in percolator-antt-core / rattle / perc-showcase) **no longer matches lean's check order** in Op 5 or Op 6. The success path and single-fault codes still match. It does not model logs |
| 6 Comments | #232, #230 and #203 are all authored by aeyakovenko (ours), so there are drafts for each |

## 1. Vault Ops 5/6 (Q1)

**Op 5, old order:**
1. `n>=5 && ix>=9`, nonDup ×5, signer, writable receipt
2. `checkPvVault`, percProg, the receipt's 5 checks
3. shares, pending==0
4. clock, then `slot+delay` overflow
5. `loadFreshPvNav`: pfl key / owner / size / magic, then the scan, then `cap+mm` overflow
6. `mulDiv`, writable vault, `pend+req` overflow, writes

**Op 5, new order:**
1. `n>=5`, nonDup ×5, then `ix>=9` (Update2)
2. vault≠receipt (unreachable after nonDup), **writable vault**, writable receipt, signer
3. `checkPvVault` (`specialize … rfl`), percProg, the receipt's 5 checks, shares, pending==0
4. **the pfl's 4 checks, hoisted into the query**
5. clock, then `requestClock` = the full `loadFreshPvNav` (the pfl checks run again, then the scan and `cap+mm`
   overflow; the result is discarded)
6. compute: `slot+delay` → `cap+mm` → `mulDiv` → `pend+req`, then the writes and **log64(65, req, unlock,
   capPayout, slot)**

What is the same:
- **Error codes:** `requestCompute_run_eq` shows the compute is exactly `checkedAdd64` / `mulDiv64`, so the codes
  match.
- **Write values:** the same six receipt words plus `vault.totalPendingShares`. The old `accruePvReceipt` ran with
  pending=0, so `active = curSh`, which is what the new code uses.
- **NAV inputs:** `capital` / `totalLockedMm` are now read before the scan instead of after it. The scan is
  read-only (`scanPvPflPosPnlLoop` / `verifyLegMarketEntryKLoop` do loads only), so the values are the same.

**Op 6, new order:**
1. `parseStrict3`, vault≠receipt (redundant)
2. **writable vault**, moved up from after the clock
3. writable receipt, signer, `checkPvVault`, the receipt's 5 checks
4. clock, `checkedSub64` (`Scalar.sub` is exactly `checkedSub64`)
5. the same 7 receipt writes plus `totalPending`, then **log64(66, oldPend, newPend, slot, 0)**

**Observable deltas** (each one changes outcomes only for a tx that fails more than one check, or adds output):
- Op 5: short ix data together with a dup account now gives `aliasedAccounts` instead of `invalidInstructionData`.
- Ops 5 and 6: a non-writable vault together with an earlier fault now reports `invalidAccountData` first. On Op 5,
  a non-writable receipt now beats a missing signature.
- Op 5: a bad pfl together with a `slot+delay` overflow now reports the pfl error first. The overflow needs
  `delay` ≈ 2^64, which `MAX_PV_WITHDRAW_DELAY` rules out at init.
- **Events (new):** these are extra `Program log` lines. The ids are distinct from Ins 51–56 / Reward 41–44.
  Clients that parse logs see 1 extra line; it is not a layout change.
- **CU:** a little higher. Op 5 checks the pfl twice and both ops now emit one log64.
- **The ELF growth** (+1,376 B) fits two inlined Update2 paths with an extra syscall each. The 2 `sol_log_64_`
  sites are confirmed in the rebuilt ELF; nothing else is diffed, because the old ELF was not kept.

**Deployment:** none. The r16 vault keys are burned. Shipping this would mean new ids under the upgrade rule.

## 2. Proofs (Q2)

- **Statements:** the indexer diff shows **0 theorem statement changes**.
  - The section context changed only in `PromiseVaultDelayedExitFwd` (27 decls). The only edit there is the
    removal of `variable (S : LocalTxSetup …)` / `{S}` / `(S)`. Every exported theorem binds `S` explicitly, so the
    removal cannot add a premise.
  - `explain_tdeps` on the 3 re-pinned targets: the only moved reachable defs are the two handlers, the new
    `request*` / `cancel*` / `Request*` / `Cancel*` / `EVT_PV_*` defs, the 2 ELF-pin defs, and `accruePvReceipt`
    (no longer reachable from Op 6).
  - Removed: the legacy kit `Entry` / `entry` / `rec_keep` / `vault_keep` / `dispatch_sel` / `commitStep` /
    `fwd_recStore` / `fwd_setPendAndAccrue` / `bindExit` / `Cur`. No ledger row pins any of them.
  - Added: `twoAcct_safe`, `commit_exit_update2`, `requestIndex` / `cancelIndex` and the four Update2 theorems.
- **Forward theorems:** they still conclude the exact receipt / vault post-state at `commitTx`.
  - `vault_request_withdraw_exists` keeps `PortfolioReady` + `navFit` + `due` + `fitPend`.
  - The route goes through `requestAction.run (requestClock …)`.
- **Level of the new theorems:** `Bounded` covers **only the fixed-account Query reads** (5 or 3 accounts, plus the
  ix arg). The Op 5 NAV scan in `requestClock` (market reads) is outside it. `Safe` = targets distinct, writable,
  program-owned, and every write in bounds, so these are SIMD-0460 hygiene theorems. Neither is a user-value
  theorem.
- **`pvCancel_requires_owner_signer`:** same statement; the proof now unfolds the Update2 query.
- **#230** (vault payout liveness; read the body and comments): untouched. `Admitted`, `CalleeFunds`, `ExitGate` and the idle-only
  `MarketChecks` all belong to Op 3 / Op 9 payout. Ops 5/6 move no funds.
- **#203:** the Ops 5/6 forward proofs no longer use the hand-written byte-offset store / keep kit; they go through
  the generic `Update2.verify`. That is the direction #203 / #232 asked for, but Verify grows by 44 lines rather
  than shrinking. Ops 7/8 and the payout ops are still on the old kit; ZTS says H2 = Ops 7/8.
- **InsuranceContract:** the `mkCap` dedup is proof-internal and the statement is unchanged.

## 3. Ledger (Q3)

- **Re-pin:** the 3 missing-unreviewed rows are `TypedCertifiedPercolatorVault.entry_ok_iff`,
  `TypedWithdrawQueueNiAgave.pvCancel_requires_owner_signer` and `TypedVaultCancelExists.vault_cancel_dispatch_exists`.
  Their replacements' fingerprints moved only through the Op 5/6 handler defs and the ELF pin. Their statements are
  identical, so they are re-pinned with verdicts unchanged (EQUIVALENT / EQUIVALENT / STRONGER).
- **`make_replacements.py`:** new section "74c779d..e37bfd9" (`_M232b`, `_P232b`). `replacements.tsv` is regenerated
  at e37bfd9.
- **Verify LOC:** 48,424 → **48,468** (empty-tree shortstat; matches ZTS).

## 4. ZTS (Q4)

- **`ZTS.md`** (36 lines): a "Zeno Task Scheduler" log for the agent workflow. It has a calibration table (gate
  floor 5–8 min, Half-1 wall time 20–45 min, the Verify LOC trajectory) and one row per step P6–P16, with estimates
  vs actuals, SHAs and LOC.
- **`.agents/skills/zts/SKILL.md`** (81 lines): the agent skill. Bisect each task into halves, land Half 1 first,
  use watchdog checkpoints, and keep `ZTS.md` updated.
- Neither file touches the program or the proofs.

## 5. AnTT (Q5)

`src/Vault/Module.antt` has the same md5 in percolator-antt-core, percolator-rattle, perc-showcase and
antt-perc-scratch. It encodes the 74c779d order.

To match e37bfd9, the model needs four changes:
- **`requestChecks1`:** split `(n>=5 && ix>=9)` into `n>=5` → nonDup → `ix>=9`. Put `isWritable 0` and
  `isWritable 1` before `isSigner 2`. Add the pfl's 4 checks (key = `V_vaultPortfolio`, owner = percProg, size,
  magic) after `withdrawAlreadyPendingV`. Move the `slot+delay` overflow out of checks1, to after `requestNav`.
- **`requestChecks2`:** drop `isWritable 0`, and put the `slot+delay` overflow first.
- **`cancelChecks`:** move `(isWritable ix 0, …)` to before `isWritable ix 1`.
- **Optional:** the vault≠receipt alias rows. They are unreachable after nonDup.

What does not need to change:
- `cancelEffects` / `accrue` still match.
- `requestEffects` matches only through `env.requestNav`. lean now computes capPayout from the pfl's
  `capital + totalLockedMm` and discards the `loadFreshPvNav` result. The values are the same (that is
  `loadFreshPvNav`'s first component), but the model's env abstraction now hides a source mismatch.
- I did not re-check the promises in `Receipts` / `Global` / `ByteLevel` against the reorder. Any promise stated
  as "rejected with code X" on a multi-fault input would need it.
- `Eff` has no log effect, so the events are out of model.
- A grep found no file in the antt trees that names `348d43ad` / `percolator_vault`, so no differential vectors pin
  the vault ELF.

## 6. Suggested comments (Q6)

**#232:**
> e37bfd9 reviewed: Vault Op 5/6 on `Query.Update2`. With one fault, codes and writes are unchanged, and no theorem
> statement changed. Observable deltas: (1) multi-fault first-error order changed (writable vault now checked before
> signer, Op 5 ix-len check after nonDup, pfl checks hoisted before the `slot+delay` overflow); (2) new log64 events
> 65/66; (3) Op 5 runs the pfl key/owner/size/magic checks twice (query + `loadFreshPvNav` in `requestClock`), so a
> few CU are wasted. Vault ELF 70,640 B `3e79c6b2` (reproduced by our build; 2 `sol_log_64_` sites). Verify +44 = 48,468. Note that `requestWithdrawVault_bounded`
> covers only the fixed-account query; the NAV scan in `requestClock` is outside it.

**#203:**
> e37bfd9: Ops 5/6 forward proofs moved off the byte-offset `Entry`/`commitStep`/`fwd_setPendAndAccrue` kit onto
> generic `Update2.verify`. That is the right direction, but Verify grew by 44 lines. Ops 7/8 and the payout paths
> are still on the old kit.

**#230:**
> e37bfd9 touches only Ops 5/6 (request/cancel; no funds move). The #230 premises (`Admitted`, `CalleeFunds`,
> `ExitGate`, idle-only `MarketChecks` on the vault payout) are unchanged; the 7 vault exit rows remain WEAKER.

## Files

- `proof-ledger/REVIEW-e37bfd9.md` (this file).
- `proof-ledger/make_replacements.py`: new section "74c779d..e37bfd9".
- `proof-ledger/replacements.tsv`: regenerated at e37bfd9.
