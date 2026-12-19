# Proof-ledger review: b07c020 → 0f6e98d (lean-svm 5196e53, unchanged)

One upstream commit: **0f6e98d** "verify: instantiate CpiUpdate2.verify_cpi for Op 2 Withdraw (#228)".

- **Files (6, +3,759 / −9):** new `PromiseInsBufWithdrawCpi.lean` (+3,702), `PromiseInsBufDelayedExitFwd.lean` (+28,
  `withdraw_zero_enabled_iff`), `PromiseMasterIndex` (+1 import), and PROOFS / INVARIANTS / README.
- **Proof-only: confirmed.** No file under `Percolator/` outside `Verify/` changed, and the lake pin is still 5196e53.
  The ELF is unchanged by source: our autobuild of 0f6e98d was still in its ELF stage at review time (no
  `elf-0f6e98d` / `proofs-0f6e98d` log yet). b07c020's proofs passed (`PROOF-EXIT=0`).
- **No `sorry` / `axiom` / `native_decide`** in the new file, and it ends with `Hygiene.auditNamespace`.

```
LEDGER 0f6e98d before:  20 same, 0 changed, 0 missing-unreviewed, 202 ok, 538 WEAKER
LEDGER 0f6e98d after:   20 same, 0 changed, 0 missing-unreviewed, 212 ok, 528 WEAKER   (10 restored, 0 weakened)
```

Date: 2026-12-19. Read-only `git show` / `git diff` in `build-tree/read-bec5e1c` and `build-tree/read-lean-svm`, plus
the ledger checker and its selftest. This review compiled no Lean. **The restores below are compile-gated:** revert the
"b07c020..0f6e98d" section of `make_replacements.py` if `proofs-0f6e98d` fails.

## Result

| Question | Answer |
|---|---|
| Q1 `after_req` / `after_ok` | **Discharged from pre-state facts**, not assumed. #232 caveat 1 is met for Op 2 |
| Q2 #228 | Gap 1 (instant pools, payout > 0) **closed** at tx and ELF level. Gap 3 (vault debit, plus packaged burns) **closed**. Gap 4 **closed** via `withdraw_cpi_checked`. Gaps 5 and 6 are open (new asks). Token-2022 is open |
| Q2 SPL | Linked to lean-svm's **classic SPL v1** model: `CpiWriteback.of_splTokenTransferV1` (`QueryCpiUpdate.lean:139`) and `splTokenTransferV1_ok_iff_splTransfer` (`HandlerCpiValidate.lean:325`), used at Cpi:2968 / :3109 |
| Q3 Program / ELF | No change |
| Q4 Ledger | **The 10 ins/buf payment rows are RESTORED** (WEAKER since e0db2ac). Other rows unchanged (pure re-pin) |
| LOC | Verify **45,721 → 49,452 (+3,731)**, about 9.5K over the 40K soft cap (§4) |

## 1. `verify_cpi` instance (Q1)

**`withdraw_cpi_validates`** (`PromiseInsBufWithdrawCpi.lean:3177`) has these premises:
- `S : Prefix 10 c wm sg ix pid` and `tag : ix[0] = 2`;
- `posPay : 0 < withdrawPayout c pool receipt mkt ix`;
- `ledger : CoreLedger (bundle10 S) stack linked pay` (pre-tx `Chain`);
- `cfg : Registered core reg fb caller stack` and `member : pubkeyToBytes core ∈ linked`;
- entry-stack `room` / `align`.

It concludes `(withdrawFullContract …).Validates withdrawPda ⟨pid, wm, sg⟩ c (dispatch (swapCpi runtime linked sPre))`,
where `withdrawFullContract = seq localModel (invoke coreScope (Core words mkt/dex − pay ; invoke SPL splTransfer))`.

- **`after_req` is discharged by `grants_and_body_enabled`** (:330), from `S`, `en`, `posPay` and `ledger` only. It
  ignores the `after` run.
- **`after_ok` is discharged by `withdraw_after_run`** (:1066) and **`withdraw_cpi_writeback`** (:2904).
  - Inputs: `S`, `en`, `posPay`, `ledger`, `cfg`, `member`, plus clock facts that `clock_on_linked` derives from
    `S` / `room`.
  - The writeback composes `linked_paid_exact` (real `Core.dispatch` via `cfg.dispatch`) with the SPL v1 writeback.
- When the local model is disabled, the error branch is proved via `run_error`.

**No `CoreRely`, no mid-run state, no `after_ok` premise on any public theorem.** This is stronger than
`linked_withdraw_of_ledger`: there is no `Ready` (so no delay > 0), and there is no `CallKeys`.

**`withdraw_cpi_settled`** (:3342) adds `en` (the local `Enabled`, = the `withdraw_enabled` pre-state iff),
`LedgerFunds c`, `pid ≠ splTokenProgId` and `core ≠ splTokenProgId`. It concludes:
- linked-runtime tx success, and `c'.accts = withdrawFullContract.commit`;
- pool `totalShares − req`, receipt `shares − req`;
- mkt cash, dex bucket total and dex `vaultBalance` each `− pay`;
- **vault `splAmount − pay`, dest `splAmount + pay`**;
- `LedgerFunds c'`, and `Protects` for every foreign owner.

The other new theorems:
- **`instant_withdraw_cpi_settled`** (:3599) is the `delay = 0` specialization (`pay = livePay`, with the 25 conjuncts
  spelled out as premises).
- **`withdraw_cpi_checked`** (:3668) gives `CheckedResult` on the pinned ELF: it halts, never traps, is deterministic,
  `ret 0 ↔ Enabled`, and `machineAccounts = commit`. It takes the usual `obs` runtime-obligation premise.
- **`withdraw_zero_enabled_iff`** is the zero-path composition asked for in b07c020.

**Nits.**
- `hCoreTok` is derivable from `cfg.token` (`splTokenProgId ∉ core :: …`).
- The ELF + effects composition (`checked` ∧ `settled`) is immediate but not stated.
- The positive / zero case split is not packaged as one theorem; it is derivable via `withdraw_eval_ok_iff`.

## 2. #228 gaps (Q2)

| Gap | Status |
|---|---|
| 1 instant, payout > 0 | **Closed**: `withdraw_cpi_settled` has no delay premise, plus `instant_withdraw_cpi_settled` |
| 2 zero payout | Closed earlier (677ca71 / 4255f5c), now with an unfolded iff |
| 3 vault debit / burns | **Closed** at tx level (both conjuncts in `_settled`) |
| 4 ELF / entrypoint | **Closed in substance**: `withdraw_cpi_checked` + `withdraw_zero_checked` (ELF `CheckedResult`) |
| 5 delayed path from request-time chain + `Inv` | Open. `en` / `CoreLedger` sit on the withdraw-time chain. PROOFS says multi-tx `LedgerTrace` composition is open |
| 6 `CoreLedger` solvency from `Inv` | Open (assumed) |
| Token-2022 | Open (`CoreLedger.tokenProg = splTokenProgId`) |

Gaps 5, 6 and Token-2022 are new asks: the old 1fe22d9 rows were single-step, classic SPL (`tokId`), and assumed
`CorePoolCpiPremises`. **#228's "done" criterion (the 10 rows RESTORED) is met, pending compile.**

## 3. Ledger (Q4)

`LEAN_REPO=build-tree/read-bec5e1c scripts/proof-ledger-check.sh origin/main` reports a clean ledger at 0f6e98d before
the edit. After the new `make_replacements.py` section, it reports **212 ok / 528 WEAKER**, and the selftest passes.

The restored rows:
- `certified_insuranceModule_withdraw_{buffer,insurance}_payment_exists`
- `handleWithdraw{,K,Buffer,Insurance}_end_to_end`
- `ins_withdraw_dispatch_end_to_end`
- `handleWithdrawK_payment_exists`
- `insurance_withdraw_{buffer,insurance}_payment_exists`

They are pinned to `withdraw_cpi_settled` + `withdraw_zero_refines`, plus `withdraw_cpi_checked` +
`withdraw_zero_checked` for the certified and entrypoint rows. Verdict: EQUIVALENT ("RESTORED").

Why restoring is justified:
- **Premises are equal or weaker.** Five old rows took a mid-run `PayExtra X`. The old `EndToEndPoolHyps` had the same
  pre-state content as `CoreLedger`.
- **Scope:** the serialized Prefix 10 tx, the same scope as the 4255f5c minPayout restore.
- **Conclusions** cover burns, mkt cash, vault and dest. Dex `total` / `vaultBalance` and `Protects` are new.
- **Extra premise:** `LedgerFunds c`, a whole-ledger fact that holds of every Agave chain.

`replacements.tsv`: only those 10 rows changed verdict. Every other row is re-pinned at 0f6e98d with no change.

## 4. Size (+3,731)

Lines by file and section:

| File / section | Lines | Kind |
|---|---|---|
| `PromiseInsBufWithdrawCpi` contract defs, `matching`, `bundle10` (1-128) | 128 | handler-specific, fine |
| Helpers: `words_apply_*`, `readByteArray_patch_{one,two}`, `u64ToLeBytes` (129-267) | 139 | **generic**, belongs in lean-svm `Contract.words` |
| Route / clock / `StagedCtx` / `grants_and_body_enabled` (268-865) | 598 | mostly per-handler plumbing |
| Core forwarded / debit checks / `withdraw_after_run` (866-1309) | 444 | per-handler CPI staging |
| **Memory and slot transport**: `readChainAcctFromSlot_eq_of_mem`, `debitStaged_mem_{mkt,dex,other}`, `slot_unchanged_other` (226), `writable_slot_committed_readback`, `transferBalanceWrites_disj_*`, `withdraw_slot_committed`, `withdraw_{spl,writable}_slots_post` (1310-2903) | **1,594** | **non-generic only in its indices**: hand transport from callee memory back to the caller slots |
| `withdraw_cpi_writeback` (2904-3176) | 273 | instance glue, including 14 `key_ne_of_idx` lines |
| `validates` / `settled` / `instant` / `checked` | 95 / 327 / 62 / 42 | public surface |
| `PromiseInsBufDelayedExitFwd` (`withdraw_zero_enabled_iff`) | 28 | **the 25-conjunct list written out again** |

Duplication:
- **Distinct keys:** 68 `have hNe… := key_ne_of_idx S (i := _) (j := _) …` lines.
- **The 25-conjunct list:** written out in full 4 times (`withdraw_eval_ok_iff`, `withdraw_enabled`,
  `withdraw_zero_enabled_iff`, `instant_withdraw_cpi_settled`), plus 7 `obtain ⟨_, _, …25⟩` destructures.
- **Superseded:** `linked_withdraw_of_ledger` and its single-step kit (`paying_withdraw` / `commit_withdraw` / `invoke`
  / `CallKeys`) in `PromiseInsBufWithdrawFwd`. Every caller should move to `withdraw_cpi_settled`.
  `delayed_settlement_of_ledger` stays: it is the only request → wait link, and gap 5 needs it.

The top abstractions, by ROI:
1. **lean-svm `CpiWriteback.of_forwarded`** (#232). Generic transport: given `Forwarded` routes for the n
   forwarded slots and a callee `Words` / `splTransfer` footprint, conclude `CpiWriteback` for the caller.
   - It replaces the 1,594-line transport block, and most of the 444 staging lines too.
   - Saves about **1.5-1.9K lines here**, and every later CPI op (vault Op 9, reward claims) gets it for free.
   - Effort: medium-high, in lean-svm.
2. **Named `WithdrawEnabled c … : Prop`** (asked in b07c020) plus field projections. Saves about **130 lines**.
   Effort: low.
3. **Distinct-key bundle:** `Prefix.keysNodup` + a `simp` / `decide` macro, or one `Distinct10` structure from `S`.
   Saves about 70 lines. Effort: low.

The generic helpers (139 lines) should move to lean-svm as well. With 1-3 done, plus removing the superseded
single-step path, Verify falls back to about 47K.

## 5. Suggested comments

### #228

> 0f6e98d: `withdraw_cpi_validates` / `withdraw_cpi_settled` (`PromiseInsBufWithdrawCpi.lean:3177/3342`) instantiate
> `CpiUpdate2.verify_cpi` for positive-payout Op 2, with `after_req` / `after_ok` **discharged** from pre-state
> (`grants_and_body_enabled`, `withdraw_after_run` + `withdraw_cpi_writeback` via `linked_paid_exact` and lean-svm's
> SPL v1 writeback). There is no delay premise.
>
> - **Closed:** gap 1 (instant pools, payout > 0; `instant_withdraw_cpi_settled`); gap 3 (vault `− pay`, dest `+ pay`,
>   pool / receipt burns, mkt / dex debits all concluded); gap 4 (`withdraw_cpi_checked`, ELF `CheckedResult`).
> - **Ledger:** our ledger restores the 10 insurance/buffer payment rows (212 ok / 528 WEAKER). This is compile-gated,
>   since our proof build of 0f6e98d hasn't finished.
> - **Closable once our proof build passes.** That is this issue's done criterion.
> - **Still open, for a follow-up issue:** gap 5 (delayed path from the request-time chain + `Inv`), gap 6 (derive
>   `CoreLedger` solvency from `Inv`), and Token-2022.
> - **Nits:** `hCoreTok` is derivable from `Registered.token`. The ELF + effects composition and the pos/zero case
>   split are not stated as one theorem.
>
> (Review: percolator-cli proof-ledger/REVIEW-0f6e98d.md.)

### #232

> 0f6e98d meets caveat 1 for Op 2: `verify_cpi` is instantiated with `after_req` / `after_ok` derived from pre-state
> facts (`CoreLedger` / `Registered` / `withdraw_enabled`), with no `CoreRely` and no mid-run premise.
>
> Cost: +3,731 Verify LOC (now 49,452). About 1.6K of that is hand-proved callee-to-caller slot / memory transport
> (`PromiseInsBufWithdrawCpi.lean:1310-2903`) that is handler-independent apart from its indices.
>
> Ask: a lean-svm `CpiWriteback.of_forwarded` (forwarded routes + callee `Words` / `splTransfer` footprint →
> `CpiWriteback`) would remove about 1.5-1.9K lines here and make the next CPI op cheap. Smaller asks: move the generic
> `words_apply_*` / `readByteArray_patch_*` helpers (139 lines) to lean-svm, name the 25-conjunct `WithdrawEnabled`
> (about 130 lines), add a distinct-key bundle (68 `key_ne_of_idx` lines), and retire the superseded
> `linked_withdraw_of_ledger` single-step path.

## Files

- `proof-ledger/REVIEW-0f6e98d.md` (this file).
- `proof-ledger/make_replacements.py`: new section "b07c020..0f6e98d" (10 restores).
- `proof-ledger/replacements.tsv`: regenerated at 0f6e98d.
