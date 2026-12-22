# Review 9e66e75..5a6f75c (d762b68 / 5a6f75c: #343, #344, #345 under #330 B1); ledger re-pinned at 5a6f75c
Static only (git show / grep on read-bec5e1c). Nothing was built, so upstream's build, axiom and certification claims are unreproduced. Files are `Percolator/Audit/ExitStep*.lean`; short names drop the `ExitStep` prefix.
**Verdict: first B1 restores, 3 / 61.** #343 is done. #344 meets its literal done-when but restores no row. #345 is partial: 0 of its 3 rows are restored.
## 1. The three issues (Q1)
**#343 short lists: DONE.** New third conjunct of `ExitStepIff` (ExitStep:505): `∀ c pid ms sg ix, AgaveTxBounds c ms sg ix → 0 < ix.size → byteArrayRead ix 0 = op → ms.length < n → P.ok … = false ∧ (P.run …).accts = c.accts`. Being part of the definition, it is on every instance (Insurance 3 / 4 / 5, Vault 5 / 6, Core 9 / 21 / 25 v1 and dyn) and on the `exitStep_iff*` theorems. It is proved once per parser in Short (`parseStrict2/3/4/7_short`, `parsePrefixStrict_short`, all over `count_short`). Vault 5 has its own `request_short` (VaultRequest:230, 16 lines), which repeats the count argument.
**#344 open legs: literal done-when met, with a strong premise.** `PvFlat` is gone and `Pre` / `Enabled` take the `Scope`. The premise is now `PvRequestPre x s c := ∃ pnl, PortfolioReady c s.metas (x.key 3) (x.key 4) pnl ∧ equity + pnl < 2^64 ∧ (LocalTxSetup c s.metas s.signers x.ix s.program ∨ PvIdle (portfolio))` (VaultRequest:35).
- **`Enabled` demands nothing of open legs.** `PvRequestEnabled x c := ∃ fs, requestAction.eval … = .ok fs` (:75) ignores the `Scope`. Fresh legs, readable markets and NAV fit are all assumed in `Pre`, so the theorem says nothing when they fail, although the handler checks them.
- **Satisfiable, but not witnessed for the instance.** VaultWitnessOpen has a fixture with an active long leg: `hReady0 : PortfolioReady …` (:460) and `open0_reqSetup : LocalTxSetup` (:345). No theorem applies `PvRequestPre` or `pvRequest_exitStep` to it.

**#345 chains: PARTIAL.** Success now comes from the instances: `exitStep_compose` (Chain:81) no longer takes `run₁` / `run₂` / `post`. `LocalTxSetup` is gone from the Insurance chain but stays on the Vault chain for open legs (`cover`, QueueChains:322). The inequality is right: with `nav1 ≤ nav2`, `old ≤ new`, and `req·nav1 + totalShares ≤ req·nav2 → old < new` (`requeue_cap_growth`, :26). But `nav2` is the NAV *before the cancel*, and both txs run in one slot. The old rows let the NAV and slot change between them.
## 2. Ledger (Q2)
**Checker at 5a6f75c: before 18 same / 0 changed / 10 missing / 212 ok / 520 WEAKER; after 18 / 0 / 0 / 215 / 527.** The 10 were pins on instances whose definition changed; only those 10 rows changed besides `reviewed_at`. Scan: 69 new or changed public theorems vs 530 WEAKER baselines, 0 text hits, 6 short-name hits (all decided below); control 18 / 18.

| restored row (all STRONGER) | new `Percolator.Audit.` name | file:line | glue |
|---|---|---|---|
| `TypedShareLedgerOps.ins_cancel_effect` | `insCancel_exitStep` + `ins_cancel_effect` | QueueInstances:102, Readback:102 | 7 |
| `TypedWithdrawQueueNi.insRequest_receipt_ni` | `insRequest_receipt_ni` | Readback:118 | 10 (+ 9 `insReq_inv`) |
| `TypedVaultAmmRewards.compiled_pv_cancelWithdraw_resets_start_slot` | same short name | Readback:181 | 10 (+ 10 `pvCancel_inv`) |

- **Your call:** `insReq_inv` (:72) and `pvCancel_inv` (:145) each have one consumer. I count them as the op's one-time reading of `Enabled`. Counted as glue, those rows are 19 and 20 lines, and a strict reading of the rule leaves 1 / 61.
- **`ins_cancel_effect` needs the instance pinned too.** The corollary drops writable, size, magic and "no other byte changes"; `InsCancelEnabled` (QueueInstances:96) and the exact commit give them.
- **Boundary:** the old rows speak of any handler state, the new ones of any serialized tx within runtime limits. B1 already treats that as neutral.
- **Refused (7):** both `*_cancel_requeue_cap_growth` and `vault_cancel_request_exists` (same slot and NAV only; Vault also fixes signers = [owner]; they rest on 88- and 96-line bespoke compose proofs). `…requestWithdraw_locks_timer_and_cap` (starts from success alone; the instance needs `Pre`). `vault_request_delayed_exists` and `handleRequestWithdrawVault_delayed_exists` (no corollary from the old premises to `ReqPost`). `ins_requestWithdraw_live_witness` (no witness). The other 51 B1 rows are not reached.
## 3. Older #330 asks, promises, size (Q3–Q5)
- **Older asks:** (1) slot-type parameter: not done (`reIdx` and the `Fin 7` transport remain). (2) `Pre` fixed by the effect, `.err 109`: not done (`Pre` is free; the alias arm says only `ok = false`). (3) Missing arms: signer, burn and non-CPI `.dupOf` still absent. (4) Replace, don't add: not done (the old `*_cancel_and_rerequest_exists`, `vault_request_withdraw_exists` and the payout iffs remain).
- **Promises:** none weakened, no public theorem removed, no `Audit/` promise file touched, nothing vacuous found.
- **LOC:** Core Audit 2045, Insurance Audit 824, Vault Audit 877 + CrossAudit 403, Verify 79964: all unchanged. `ExitStep*` separately: **2483 → 3375** (4 → 11 files). No program, `.so` or lean-svm pin (2db81bbf) change.
- **Duplication over 100 lines:** the two compose proofs (184) cover the same flows as the old `ins_buf_cancel_and_rerequest_exists` and `vault_cancel_and_rerequest_exists`. This is overlap by purpose; I did not measure removable lines.
## 4. Issue drafts (Q6)
1. **Vault Op 5: success must imply the leg checks.** In VaultRequest:35 / :75 / :251, move `PortfolioReady` and NAV fit from `PvRequestPre` to `PvRequestEnabled` (read through `Scope`), and prove `ok → Enabled` without `Pre` (`clock_of_run`, :118, already starts from the run alone). Replace `LocalTxSetup` with the distinct prefix plus the visited markets. Add a ≤ 10-line read-off and a forward corollary. *Done when* the 3 Vault 5 rows are restored.
2. **Chains: allow time and NAV to move between the two txs.** In Chain:81, let the second stage start from any state that keeps the receipt (and vault) bytes with slot ≥ the cancel's; price `nav2` there. Allow any signer list containing the owner. *Done when* the 3 chain rows are restored with ≤ 10 lines each over shared `Ready → Enabled` lemmas, and the old rerequest theorems are deleted.
3. **Instance witnesses.** Apply `insRequest_exitStep` to a fixture with exit cap 40, and `pvRequest_exitStep` to the open-leg fixture (VaultWitnessOpen:345 is private, :460 is a local `have`; export both). *Done when* `ins_requestWithdraw_live_witness` is restored and `PvRequestPre` has a stated open-leg witness.
## 5. Suggested comments
> **#343:** Done at 5a6f75c (static review). Every instance now rejects short account lists, and three ledger rows are restored: `ins_cancel_effect`, `insRequest_receipt_ni`, `compiled_pv_cancelWithdraw_resets_start_slot`. Optional: build Vault 5's `request_short` on `count_short`.

> **#344:** `PvFlat` is gone and open legs are covered. The 3 Vault 5 rows are still not restored: leg readiness, NAV fit and `LocalTxSetup` sit in `Pre`, so a successful run does not imply the legs were fresh. Please move those checks into `Enabled` and prove `ok → Enabled` without `Pre` (draft 1).

> **#345:** Success now comes from the instances and the cap inequality is right. Please keep this open: both txs run in one slot at one NAV, while the old theorems let slot and NAV move in between, and the Vault chain still needs `LocalTxSetup` for open legs. None of the 3 rows is restored (draft 2).

> **#330:** First B1 restores: 3 / 61 (ledger 215 ok / 527 WEAKER). Still open here: slot-type parameter, `Pre` fixed by the effect with `.err 109`, the signer / burn / `.dupOf` arms, and deleting the theorems these instances replace.

**Not checked:** no build, axiom or orphan check; proof bodies read, not compiled; the restored rows' strength was compared by reading the statements; duplication only by a text scan of `Audit/`, `Vault/Proofs/` and the `DelayedExitFwd` files.
