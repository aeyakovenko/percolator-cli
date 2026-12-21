# Review dcd2a48..ac2fe22 (#330 B1 Half 2a: 8dfc330 / ac2fe22); ledger re-pinned over 952e58c..ac2fe22
Static only (git show / grep on read-bec5e1c, lean-svm 2db81bbf via read-lean-svm). Nothing was built, so upstream's "Astra 0 P0 / 0 P1, 12/12 certified" is unreproduced. "Queue" = `Percolator/Audit/ExitStepQueueInstances.lean` (new, 738 raw / 646 stripped).
**Verdict: PARTIAL. Five real instances, 0 / 61 B1 rows restored.** Three rows are close: one missing reject arm, plus a short read-off for two of them.
## 1. Instances (Q1)
| op | instance | `Pre` | proof lines (nonblank) |
|---|---|---|---|
| Insurance 5 Cancel | `insCancel_exitStep` Queue:233 | True | 15 |
| Insurance 3 Close | `insClose_exitStep` :262 | True | 23 |
| Insurance 4 Request | `insRequest_exitStep` :312 | True | 30 + `insReq_input` 7 |
| Vault 6 Cancel | `pvCancel_exitStep` :399 | True | 32 |
| Vault 5 Request | `pvRequest_exitStep` :568 | `PvFlat` (no active leg) | 106 + 4 private helpers 93 |

- **Not derived from `exitStep_iff*`.** Those theorems still have 0 consumers, including `exitStep_iff_nonCpi` (ExitStepProofs:101). Each instance is one handler proof packed by the new `exitStep_of_queue` (:33, 24 lines). That lemma takes the ok-iff, the exact commit and the alias reject as hypotheses and derives only the rollback and the `ExitStepIff` shape.
- **Allowed.** These ops have hand-written dispatch, so ACCEPT (c) permits one handler proof per op. None is per-row. The three Insurance proofs wrap existing `*_refines` theorems; both Vault proofs rebuild the route from the dispatcher.
- **`ExitStepIff.toStage` gains its first non-Core consumer**, `exitStep_compose` (:158, 35 lines). It assumes that both runs succeed (`run₁`, `run₂`) and that the final state holds (`post`). `insCancelRequeue_compose` (:348) and `pvCancelRequeue_compose` (:679) take these from the old `*_cancel_and_rerequest_exists`, under two `LocalTxSetup`s. The forward half of the instances is never used, and the chains need 16 and 21 more proof lines (limit ~10). "Zero LocalTxSetup" is true of the five instances, not of the two chains.
## 2. Our four asks (Q2)
`ExitStep.lean`, `ExitStepProofs.lean` and `ExitStepInstances.lean` are byte-identical to d62c15b.
1. **Slot-type parameter: not done.** `reIdx` (Queue:151) is the needed index map, but only as a local helper. Core 9 / 21 / 25 still use the `VaultSlot` → `Fin 7` transport.
2. **`Pre` pinned, `.err 109`: not done.** `Pre` is still free (ExitStep:484) and the alias arm still says only `ok = false` (:501). The code is already proved for Insurance 4 / 5 (`alias_error`, PromiseInsBufDelayedExitFwd:55) and 3 (`close_alias`, same file). The new file re-proves the reject without it.
3. **Missing arms: partly done.** Hand-written dispatch exists for non-CPI, all-distinct ops only (`exitStep_of_queue`). Signer authority, burn and non-CPI `.dupOf` are absent.
4. **Replace, don't add: not done.** The six old payout iffs and the six `*_iff_of_exitStep` remain (`BufferAndInsSafety` changed only for #309's `splV1Flow` shape). The queue promises (Insurance / Vault `Audit`) still take `LocalTxSetup`; no Audit promise uses the new instances.
## 3. Vacuity and duplicates (Q3)
- **`Pre` is satisfiable for all five:** four are `True`. The existing Vault request fixture is flat (`requestWithdrawBooksAndAuthNV_proved`, Vault/Proofs/Vault.lean:1411) and commits. The Audit NVs also give a committing run for the other four ops. No witness is stated for the instances themselves.
- **Duplicate premise: right.** All-`.distinct` plus the reject arm matches DUP-TABLE (Insurance 0–5 and Vault 0–9 reject every duplicate they read). Trailing accounts are unconstrained.
- **Hole: short account lists.** `PrefixWithDup.lenLe` (ExitStep:85) and `DupViolates` (:308) both assume `n ≤ ms.length`, so a tx with fewer accounts is in neither arm. The handlers do reject it; the theorem does not say so.
## 4. Ledger (Q4)
- **Checker:** 18 / 0 / 0 / 212 / 530 before and after the re-pin at ac2fe22. 0 of 154 pinned names drifted, so no pin reaches a #309 or #329 change. Besides `reviewed_at`, only 10 refused rows changed (new reason + the instance pinned in `new_names`). Scan: 57 new or changed public theorems vs 530 WEAKER baselines, 0 hits; control 18 / 18.
- **#309 Audit changes: EQUIVALENT by reading.** `mktOracleFresh` is `slot ≤ last + stale`, equal to each old form; `ceilDiv` has the same body as `liqCeilDivNat`; `splXfer`, `liqKSide`, `liqRawLossNat` and `legsFramedExcept` only name old text.
- **B1 restored: 0 / 61.** Refused, by reason:
  - **Short-list hole (3):** `ins_cancel_effect` (otherwise fully covered), `insRequest_receipt_ni`, `compiled_pv_cancelWithdraw_resets_start_slot`. The old text gives "success ⇒ the accounts parsed". The last two also need a read-off corollary, because `Enabled` is only `∃ fs, action.eval … = .ok fs`. *Judgement call:* our own B1.md §1 / §4 has the same hole and calls `StrictInput.Prefix n` neutral. Under that looser reading `ins_cancel_effect` would pass now (1 / 61); I applied the owner's "at least as strong as OLD".
  - **Vault 5 is flat-only (3):** `…requestWithdraw_locks_timer_and_cap`, `vault_request_delayed_exists`, `handleRequestWithdrawVault_delayed_exists`. The old rows cover open portfolios.
  - **Chains (3):** both `*_cancel_requeue_cap_growth` rows (no cap inequality is stated) and `vault_cancel_request_exists` (flat-only). All three also rest on the old bespoke proof.
  - **NV (1):** `ins_requestWithdraw_live_witness` has no instance witness with cap 40.
  - **No instance or corollary (9):** Insurance 0, the seven queue-ledger rows, and the helper `ins_dispatch_cancel_run`, which waits for its consumer. The other 42 rows (Core 7, Reward) are untouched.
## 5. Audit LOC and ELF (Q5)
Core Audit **1965 → 1947** (#309), Impl 1731. Insurance Audit 824, Vault Audit 877 + CrossAudit 403, and the insurance surface 5932 / P1 809 are unchanged. Outside these counters, `Audit/ExitStep*` went **1837 → 2483**. Insurance Proofs 29124 → 28793 (#329). No program, `.so` / sha pin or lean-svm pin (2db81bbf) change. **Duplication, about 140 lines by block size:** `parseStrict2/3/4_alias` + 2 helpers (57) re-prove, without the error code, what lean-svm `StrictInput.pair` / `four` / `reject` (StrictInputCore.lean:93-107) give; the Vault 5 / 6 routes (about 50) repeat `parseVault5_route` / `parseCancel3_route` (Vault/Proofs/Vault.lean:198 / :249); `flat_clock` (37) repeats the clock block of `vault_request_withdraw_exists`.
## 6. Suggested #330 comment
> **Reviewed ac2fe22 (static). Good: five real `ExitStepIff` instances over the real dispatchers. 0 of the 61 B1 rows are restored yet, but three are close.**
>
> **Closest rows:** `ins_cancel_effect`, `insRequest_receipt_ni` and `compiled_pv_cancelWithdraw_resets_start_slot`. `ExitStepIff` says nothing when a tx has fewer than `n` accounts, while the old theorems do. Our sketch in this issue missed that case too. Add the arm `ms.length < n → ok = false ∧ accts = c.accts`. For the last two, also add a corollary of ≤ 10 lines that reads off the signer, the key bindings and the written fields.
>
> **New gaps:**
> 1. Vault Op 5 is proved for flat portfolios only, because `Pre` / `Enabled` cannot see trailing accounts. Pass them the `Scope`, as `Eff` already gets. Core Op 7 with open legs needs the same.
> 2. The two cancel → re-request chains take their success from the old `*_cancel_and_rerequest_exists` under `LocalTxSetup`. Derive it from the instances' `Enabled → ok` direction, and state the cap-growth inequality.
>
> **Still open from our last comment:** the slot-type parameter (`reIdx` is the map you need; `exitStep_iff*` still has no consumer), `Pre` fixed by the effect and `.err 109` in the alias arm (already proved for Insurance 3 / 4 / 5), the signer, burn and `.dupOf` arms, and replacing the old iffs. For 109, use `StrictInput.pair` / `four` / `reject` from lean-svm instead of the new `parseStrict*_alias` lemmas. About 140 lines of the new file repeat existing proofs (these, the two Vault routes and the clock block); state the existing ones over `StrictInput.Prefix` and share them. The self-authority form is still aeyakovenko/lean-svm#128 item 34; no new lean-svm work is needed.
## 7. Issue drafts (gaps not covered by the four asks)
1. **`ExitStepIff`: add the short-account-list reject arm.** For `AgaveTxBounds`, op byte = `op` and `ms.length < n`: `P.ok = false ∧ (P.run …).accts = c.accts`. Prove it once per parser (`parseStrict2/3/4`, Vault 5's `n >= 5`, `parsePrefixStrict`). *Done when* all instances carry it and the three rows above are restored.
2. **`ExitStepIff`: let `Pre` and `Enabled` read the trailing accounts.** Change both to `Query.Inputs (Fin n) → Scope → Chain → Prop`. *Done when* `pvRequest_exitStep` covers open portfolios (`vault_request_withdraw_exists` already proves the forward case under `PortfolioReady`) and `PvFlat` is gone. It blocks the 3 Vault 5 rows, `vault_cancel_request_exists`, vault cap growth and the open-leg rows of `B1.core7`.
3. **Cancel → re-request: derive the chain from the instances.** Drop `run₁` / `run₂` / `post` from `exitStep_compose`, take success from `Enabled`, replace `LocalTxSetup` with `PrefixWithDup`, and state `old cap ≤ new cap` when NAV has not fallen (strict when it rose enough). *Done when* the 3 `B1.queue-chain` rows are restored.
