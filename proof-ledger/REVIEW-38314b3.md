# Proof-ledger review: 9b61529 → 38314b3 (lean-svm 5430cfc, unchanged)

One upstream commit: **38314b3** "Guard 5 short-account reads for #235, recertify 3 ELFs, add boring_99".

What changed:
- **Program source:** `Core/SimpleOps.lean` +1, `PercolatorVault.lean` +4, `RewardModule.lean` +1. These are 6
  `require`s in 5 handlers.
- **Verify:** pins, plus 3 proof-script touch-ups (+19 / −18).
- **Tests:** `svm-runner/src/boring_tests.rs` +239 (boring_99).
- **Unchanged:** lake pin, insurance module, ABI. No `sorry` / `axiom` / `native_decide` added.

Build status: there is **no autobuild of 38314b3 yet, so everything below is compile-gated on `proofs-38314b3`**. The
ELF hashes come from the pin files and we have not rebuilt them.

```
LEDGER 38314b3 before: 19 same, 8 changed, 24 missing-unreviewed, 181 ok, 528 WEAKER
LEDGER 38314b3 after:  19 same, 0 changed,  0 missing-unreviewed, 213 ok, 528 WEAKER   (31 re-pinned + 1 SAME->EQUIVALENT, 0 weakened)
```

Date: 2026-12-19. Method: read-only `git show` / `git diff`, plus the checker and an indexer stmt / tdeps diff of
9b61529 against 38314b3. No Lean compiled, nothing run.

## Result

| Q | Answer |
|---|---|
| 1 Guards / ELFs | 6 guards in 5 handlers (table below). Each one only turns a read past `data_len` into a clean error. **No input that succeeded before now fails** (per input for Op 19 / Op 3 / Op 9 `vaultPfl` / SubmitBid; on every reachable state for Op 4 `vaultFeeTok` and Op 9 `dex`). ABI is unchanged. 3 ELFs re-pinned; insurance `d7bb33e1` unchanged |
| 2 #235 coverage | **The source side is complete** for every site the done-check named (Withdraw was already guarded in dae6a4c / accb07b). **The model side is still open:** at lean-svm 5430cfc, `rawLoadU64` (Runtime:1885) and `slotByte` (World:334) are still total. So the stated done-check ("an unguarded Withdraw fails to verify") is **not met**, and #235 is not closable on the model |
| 3 Proofs | **No theorem statement changed.** All 20 moved theorems have identical statement and ctx. The only reachable definitions that moved are the 5 handlers and the 3 ELF pins. Verify **+19 / −18 = 48,618** |
| 4 boring_99 | LiteSVM test on `mainnet_svm()` (258 gates, including the two SIMD-0460 gates) that a 0-byte account fails at each of the 6 sites with a non-fault error. Its asserts are weak (§3) |
| 5 AnTT | Insurance is unchanged, so **Ins needs nothing.** Core changes only at Op 19: svm-antt `Core/Life.antt closeAccount` needs one `req`, and the `ca-e-tiny` / `ca-e-empty` vectors re-snap. percolator-antt-core has no Core Op 19, **but its Vault Op 9 model (`Vault/Module.antt:161,165`) encodes the old faults and must follow** (§4) |

## 1. Guards (Q1)

| Program / op | Check added (before the first load) | Error | Old success set kept because |
|---|---|---|---|
| Core Op 19 CloseAccount (SimpleOps:332) | `dlen == PflOff.size \|\| dlen == Market.size` before loading the magic | `InvalidAccountData` (4<<32) | Both success branches already required `dlen == PflOff.size` or `== Market.size`. Only the error changes (`invalidMagic` becomes `InvalidAccountData`) for a wrong-size Core-owned account |
| Vault Op 3 WithdrawVault (PV:1390) | `dataLen vaultPfl == PflOff.size` before loading `totalIm` | `InvalidAccountData` | `pvDepositMktCount` (PV:784) always makes the same check with the same error a few lines later. The check is hoisted; only the error *order* changes (it now comes before `lockupActive`) |
| Vault Op 4 TakeoverLiquidate (PV:1488) | `dataLen vaultFeeTok >= 165`, after the key pin, before loading `amount@64` | 505 `feeTokBad` | *Reachable-state argument.* `vaultFeeTok` is key-pinned to the init account: 165 B, owner = vault PDA, `close_authority` = None (PV:1135/1141; the u32 at 128 spans the tag byte at 129). The vault never CPIs SPL `CloseAccount`, so on every live state the account is ≥165 |
| Vault Op 9 SettleMatured (PV:1833) | `dataLen dex == DexOff.size` before reading `quoteMint` | `InvalidAccountData` | *Reachable-state argument.* `dex` is key-pinned to `vault.dex`, which was checked at init as a Core-owned `DexOff.size` account. No realloc / resize exists in `Percolator/Core` or the vault (grep), and Op 19 closes only Pfl / Market sizes |
| Vault Op 9 SettleMatured (PV:1839) | `dataLen vaultPfl == PflOff.size` before loading `totalIm` | `InvalidAccountData` | `pvDepositMktCount` makes the same check later, so this is a hoist |
| Reward Op 2 SubmitBid (RM:961) | `dataLen targetEscrow >= 165`, after the key pin, before loading `amount@64` | 413 `vaultMismatch` | Success requires `TransferChecked` into `targetEscrow`, which SPL rejects unless it is a valid account of 165 B or more. The escrow is also pinned at init via `checkInitializedTokAcc` (no close authority) |

- **Behaviour:** on mainnet (SIMD-0460) these inputs used to fault with `AccountDataTooSmall`. Now they fail with a
  clean error. Before the gate they read 0 and failed later (or, at Op 3 / Op 9 `vaultPfl`, at the same check).
  Nothing that could succeed now fails.
- **ABI:** no instruction layout, account list or opcode changed. Only error codes and their order change, on
  rejecting paths.
- **ELFs** (from `TypedCertifiedIndex` and the leaves):

| ELF | old size / sha | new size / sha |
|---|---|---|
| percolator.so | 113,920 / `642e7ef2…cccdd` | 113,992 / `1b99d313…169c7` |
| percolator_vault.so | 69,040 / `860dec79…7411f` | 69,264 / `348d43ad…4c56c` |
| reward_module.so | 38,672 / `48a83296…8b894` | 38,720 / `db6e906d…cd5b5` |
| insurance_module.so | 29,352 / `d7bb33e1…` | unchanged |

- **Round 16 on mainnet** (85709e4, keys burned) still runs the unguarded bytes. Per the upgrade rule, these fixes
  ship only with a new-ids round.

## 2. Proofs and ledger (Q3)

- **Statement diff 9b61529 → 38314b3:** every ledger-moved theorem (20 of them, rows plus replacement targets) has an
  identical statement and an identical section ctx.
- **What `explain_tdeps` shows moving:** only `handleCloseAccount` (14), `handleWithdrawVault` (4),
  `handleSettleMaturedWithdrawVault` / `handleVaultTakeoverLiquidate` (2 each), `handleSubmitBid` (2), and
  `expectedElfSize` / `expectedSha256Hex` (4 certified-leaf rows).
- **How the proofs absorb the guards:**
  - `op19_closeAccount_constructive` adds a `lenOr` from the existing `len` (`true_or`).
  - `Ready.burned` (VaultPayFwd) discharges the new require from `h.portfolio.2.1` (the existing size fact).
  - `withdrawChecks` gets `iterate 42 → 44`.
  - **No new premise anywhere.**
- **Ledger:** `make_replacements.py` gets a new section "9b61529..38314b3". It re-pins the 31 rows (7 changed + 24 missing) whose old or
  replacement name moved, with verdicts unchanged. It also adds `TypedCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds`
  (was SAME, moved to `AbstractCompanionSuite` with an identical statement; only `handleWithdrawVault` moved) as
  EQUIVALENT.
- **Verify LOC:** 48,617 → **48,618** (+19 / −18 = +1, numstat).

## 3. boring_99 (Q4)

`boring_99_issue235_short_account_guards` runs on `BoringEnv::new` → `mainnet_svm()` (main.rs:2142). That is LiteSVM
0.18.2's mainnet set plus 6 gates, asserted to be 258, including `virtual_address_space_adjustments` and
`account_data_direct_mapping`, the SIMD-0460 pair. So it does run under the faulting rule. It sets up the following
and sends one tx per site:
- a real market, a PercolatorVault plus an LP receipt, and a Reward cfg plus a live epoch;
- for each site, the target account swapped for a 0-byte one with the right owner. The sites are Core Op 19 (fresh
  Core-owned 0 B), Vault Op 3 `vaultPfl`, Op 4 `vaultFeeTok`, Op 9 `dex` and then Op 9 `vaultPfl`, and Reward Op 2
  `targetEscrow`.

It asserts that the error is **not** `AccountDataTooSmall` / `InvalidRealloc` / `AccessViolation`, and **is**
`InvalidAccountData` or *any* `Custom(_)`.

Weaknesses (nits, not blocking):
- **Any custom code passes.** An earlier unrelated reject would also pass. For example, Op 4 uses dummy `ammCtx` /
  victim / feed accounts and Op 9 uses data `[9]` with no matured request, so a later reject could mask a missing
  guard if the order changed. Asserting exactly `InvalidAccountData` / `Custom(505)` / `Custom(413)` would pin each
  guard.
- **There is no negative control** showing that the pre-38314b3 ELFs fault under the same env, which is what the r16
  replay in #235 did.
- **Only 0-byte cases are tested.** There is no 1..164 B or `DexOff.size − 1` case.

## 4. AnTT impact (Q5)

- **insurance_module.so: unchanged.** The svm-antt Ins code (`InsFull` / `InsS` / `WdStrict` …) and the
  percolator-antt-core `Ins/*` need **nothing**.
- **percolator.so: changed only at Op 19.** (Vault: see the last bullets.)
  - In svm-antt `src/sBPF/Core/Life.antt` `closeAccount` (line ~161, in `svm-antt`, `svm-antt-core` and
    `svm-antt-sbf`), insert one line after `req (keq (kOwner 0) kProg) E_OWNER` and before `set L_X (dat 0 4 (lit 0))`:
    ```
    , req (vor (veq (dlen 0) (lit PFL_SIZE)) (veq (dlen 0) (lit MKT_SIZE))) E_ACCDATA
    ```
    `E_ACCDATA` = 4<<32 = lean-svm `Err.invalidAccountData`.
  - Without this line, svm-antt's SIMD-0460 machine (see `FaultTest.antt`) **faults** on a short Core-owned account,
    while the new lean ELF returns `InvalidAccountData`. Wrong-size accounts of 4..N bytes with a non-Pfl /
    non-Market magic would also differ: `invalidMagic` versus `InvalidAccountData`.
  - The inner `dlen == PFL_SIZE` / `MKT_SIZE` checks become redundant, as upstream left them. Keep them for
    identical ordering.
  - Suggested extra vector in `tools/sbpf/core/core-cases`: Op 19 on a Dex-sized Core-owned account, expecting
    `InvalidAccountData` (was `invalidMagic`).
- **svm-antt `tools/sbpf/core/core-cases`:** `ca-e-tiny` (2 B `"5046"`) and `ca-e-empty` (0 B) already exist. Their
  expected outcomes are snapped from a lean `percolator.so` (`snap_core.rs`). Re-snapped against `1b99d313…`, they move
  from the SIMD-0460 fault to `InvalidAccountData`, and the Prog matches only with the `req` above. `ca-e-pfl-len`
  (Pfl magic, +8 B) and `ca-e-uninit` keep their results. `Core/Measure.antt` only computes `length (cp closeAccount)`
  (no pinned number found). No docs pin Op 19.
- **The Ins CPI differential** (`docs/RUNTIME.md:223`, callee `frozen-5803a0d/percolator.so` `642e7ef2…`) exercises
  Core Op 9 / 25 only. It is unaffected, and re-running it against `1b99d313…` is optional.
- **percolator-antt-core Vault Op 9 (`src/Vault/Module.antt` `settleChecks1`) must follow.** It ports "the Lean
  source's `require` order and error codes" and encodes the **old** faults:
  - `:161` `(leb (D_quoteMint + 32) (len db (key ix 4)), ACCOUNT_DATA_TOO_SMALL)` becomes
    `(eqb (len db (key ix 4)) DEX_SIZE, invalidAccountData)`.
  - `:165` `(leb (F_totalIm + 8) (len db (key ix 5)), ACCOUNT_DATA_TOO_SMALL)` becomes
    `(eqb (len db (key ix 5)) PFL_SIZE, invalidAccountData)`.

  Use `perc.Core.DEX_SIZE` / `PFL_SIZE`. The positions stay the same (`:161` after the destTok owner row, `:165` after
  `lockupActive`). The new rows are stricter (`==` size, not `>=` offset), which matches upstream exactly. Consumers
  that unfold `settleChecks1` (`Receipts.antt:364,393`, `Linked.antt:385,417`, `Global.antt:763`) use `grind_qf` over
  `allOk` and should re-check unchanged. Vault Op 3 / Op 4 are not ported there (slice 1 = Ops 5 / 6 / 9), and Reward
  is not modelled.
- **percolator-antt-core has no Core Op 19 model**, so it needs nothing on the Core side.

## 5. Suggested #235 comment (Q6)

> 38314b3: the source side of the done-check is covered. Guards were added before the first data load at Core Op 19
> (`dlen ∈ {Pfl, Market}`), Vault Op 3 / Op 9 (`vaultPfl == PflOff.size`, which hoists the existing
> `pvDepositMktCount` check), Vault Op 9 (`dex == DexOff.size`), Vault Op 4 (`vaultFeeTok ≥ 165`, 505) and Reward
> SubmitBid (`targetEscrow ≥ 165`, 413). Each guard rejects only accounts too short to have succeeded before, so a
> mainnet fault becomes a clean error. ABI is unchanged. Re-pinned ELFs: Core `1b99d313…`, Vault `348d43ad…`,
> Reward `db6e906d…`; insurance is unchanged. No theorem statement changed (our ledger re-pins with no loss).
>
> Still open on the model side: at lean-svm 5430cfc, `rawLoadU64` (Runtime:1885) and `slotByte` (World:334) still
> return a value past `data_len`. So an unguarded handler still verifies, and the stated done-check is unmet. Either
> make raw loads fault past `data_len`, or state that the bounded-`Query` path plus these source guards is the
> resolution and close this with that caveat. Nit: boring_99 accepts any `Custom(_)`. Asserting the exact code per
> site (`InvalidAccountData` / 505 / 413) and adding a pre-fix fault control would pin each guard.

## Files

- `proof-ledger/REVIEW-38314b3.md` (this file).
- `proof-ledger/make_replacements.py`: new section "9b61529..38314b3".
- `proof-ledger/replacements.tsv`: regenerated at 38314b3.
