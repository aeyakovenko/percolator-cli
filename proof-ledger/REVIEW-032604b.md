# Proof-ledger review: 677ca71 → 032604b (lean-svm 955345a, unchanged)

One upstream commit: **032604b** "Saturate InsuranceModule combined NAV (I + F) and fold 677ca710 Astra fixes"
("Fixes #238").

- **Files (15, +607 / −193):**
  - `Percolator/InsuranceModule.lean` (+29 / −5): the program change (§1).
  - `Verify/AbstractInsuranceSpecs.lean` (+242 / −75): `depositNavOfRun` / `mintOfRun` re-proved by hand (no
    `svm_symexec`), `satAdd64_toNat` / `halfDen_toNat` / `half_mulDiv_le`, the deposit statements over the true Nat
    `I + F`.
  - `Verify/AbstractInsuranceSpecsModel.lean` (+15 / −5): `DepositPricing` piecewise, `InsPoolStep.deposit` widened,
    `insDepositMint65Nat`.
  - `Verify/InsuranceContract.lean` (+43 / −22): `navRec` saturates, `RequestReady.navFit` dropped,
    `satAdd64_toNat` / `satAdd64_ge_left` / `nav_ok_overflow_saturates`, unused `fits_of_ge` / `fits_of_eq` removed.
  - `Verify/PromiseInsBufWithdrawFwd.lean` (+27 / −8): `Entry.distinct` removed, `Entry.pool_ne_rec` added.
  - `Verify/PromiseCompBackwardSafety.lean` (+29 / −1): `handleWithdrawK_minPayout_enforced` gains conjuncts.
  - `PromiseInsuranceLp` / `PromiseCoreMktInsLaw` / `AbstractInsuranceSpecsTrace`: proof adjustments.
  - The ELF re-pin (2 × ±2), PROOFS / INVARIANTS / README, and a LiteSVM test `boring_98_issue238_…` (+136).
- **lean-svm:** pin unchanged at 955345a.

```
LEDGER 677ca71:  20 same, 0 changed,  0 missing-unreviewed, 201 replaced-ok, 539 replaced-WEAKER   (clean)
LEDGER 032604b:  20 same, 11 changed, 22 missing-unreviewed, 178 replaced-ok, 529 replaced-WEAKER (before review)
LEDGER 032604b:  20 same, 0 changed,  0 missing-unreviewed, 201 replaced-ok, 539 replaced-WEAKER  (after review)
```

Date: 2026-12-19. This review is read-only:
- `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c` (fetched);
- `llvm-objdump` (platform-tools v1.58) on two ELFs **already built locally** by the autobuild (§3);
- reading `svm-antt` `src/sBPF/{Ins,InsFull}.antt` and `percolator-antt-core` `src/Ins/{Module,Promises}.antt`;
- issue #238 (third party, read as data) and our posted comments on #232 / #235 / #228;
- the ledger checker and its selftest.

No Lean was compiled by this review. **Our autobuild compiled 032604b**: `build-tree/bc2a0c6/proofs-032604b.log`
ends `PROOF-EXIT=0` (07:41Z), with 0 `error` / `sorry` lines and every hygiene / axiom audit PASSED
(`[propext, Classical.choice, Quot.sound]`).

Abbreviations: `IM` = `Percolator/InsuranceModule.lean`, `IC` = `Verify/InsuranceContract.lean`, `AIS` =
`Verify/AbstractInsuranceSpecs.lean`, `AISM` = `Verify/AbstractInsuranceSpecsModel.lean`, `WFWD` =
`Verify/PromiseInsBufWithdrawFwd.lean`, `DFWD` = `Verify/PromiseInsBufDelayedExitFwd.lean`.

## Result

**#238 is fixed in source, bytes and proofs.** All three `I + F` adds saturate with Core's exact expression, the
deposit mint avoids the dilution that saturating alone would cause, and `navFit` is gone from every theorem that
carried it.

| Question | Answer |
|---|---|
| Where `I + F` saturates | `depositNav` (IM:486, Deposit), `navQuote` (IM:1061, the RequestWithdraw query) and `requestNav` (IM:1070, its SolanaM specialization), all via `satAdd64 a b = if a > MAX − b then MAX else a + b` (IM:483), the same expression as Core `Kernels.lean:677`. Withdraw has no NAV add (cash only) |
| Payout / mint correctness | **No undercut of cash payouts.** `navSat ≥ I` (`satAdd64_ge_left`, IC:93), and `I` is itself a u64, so at fixed `S` the cap `floor(req·MAX/S)` ≥ any live payout `floor(req·I'/S)`. One narrow case can clip the exiter (§1b), by at most `floor(req·(I+F−MAX)/S) + 1` atoms, kept by the pool. **No dilution on deposit:** above 2^64 the mint is proved ≤ the exact pro-rata amount |
| Other behaviour change | First deposit (`S = 0`) on a market with `I + F + amt ≥ 2^64` still overflows, as before. The Deposit event's `nav` arg and the request's `exitCap` now carry the saturated value. No change to Withdraw / Close / Cancel |
| "Astra fixes" | Three **proof-only** items, matching our REVIEW-677ca71 §1c / §1e / §5e: `Entry.distinct` is now derived, `handleWithdrawK_minPayout_enforced` regains the full plan and the CPI gates, and the unused `fits_of_ge` / `fits_of_eq` are removed. No check-order, error-code or event change |
| ABI | Unchanged (accounts, ix layouts, event ids) |
| `navFit` | **Dropped** from `RequestReady`, so it's gone from `ins_buf_request_withdraw_exists`, `ins_buf_request_matures_after_delay`, `ins_buf_cancel_and_rerequest_exists`, `delayed_settlement` and `delayed_settlement_of_ledger` (and `price` / `request_enabled` / `request_forward`). New: `nav_ok_overflow_saturates` |
| `Entry.distinct` (#232 caveat 2) | **Removed from `Entry`.** Derived as `Entry.pool_ne_rec` (WFWD:1339) inside `linked_withdraw(_of_ledger)` / `delayed_settlement(_of_ledger)` from pool size ≥ 168 vs receipt size 136. `paying_withdraw(_reaches_core)` take it as an explicit hypothesis |
| `after_ok` / `verify_cpi` / #228 | Unchanged: `verify_cpi` / `ledger_cpi` / `protects_cpi` still unused; #228 gaps 1, 3-6 unchanged; no `withdraw_enabled`, no `run_error` minPayout corollary |
| ELF | **29,352 B `d7bb33e1…bca4`** = our autobuild of 032604b (`--certify-strict`). Up to call offsets, the diff vs `4064730e…` is confined to `requestNav`, the Op 4 caller, `depositNav`, the new `depositMintShares` and the Op 1 call site (§3) |
| Ledger | **0 restored, 0 weakened.** 33 moved rows re-pinned. `navFit` is cited in no row's reason, so it restores nothing. The 10 payment rows lose two assumed premises but stay WEAKER on the e0db2ac residual |
| LOC | Verify **45,046 → 45,294 (+248)**, now 5,294 over the 40K soft cap. Program +24 |
| AnTT | Must follow on Deposit and Request (§5b). The Withdraw error-precedence mismatch from 677ca71 is unchanged |

## 1. Program (Q1)

### 1a. The change

| Site | 677ca71 | 032604b |
|---|---|---|
| `satAdd64` (IM:483) | n/a | `if a > 0xFFFF_FFFF_FFFF_FFFF − b then 0xFFFF_FFFF_FFFF_FFFF else a + b` (inline) |
| `depositNav` kind 0 (IM:486) | `checkedAdd64 ins fronted` → `ArithmeticOverflow` | `satAdd64 ins fronted`; then front cap `fronted ≤ mulDiv64 navSat maxFrontBps 10⁴` (unchanged code, saturated input) |
| Deposit mint, `S > 0` (IM:588) | `mulDiv64 amount totSh nav` | `depositMintShares kind mData amount totSh nav` (IM:500, noinline): kind 0 reloads `I`, `F`; if `I > MAX − F`, `mulDiv64 (amount >>> 1) totSh halfDen` with `halfDen = (I>>>1) + (F>>>1) + ((I&&&1) ||| (F&&&1)) = ceil((I+F)/2)`; else `mulDiv64 amount totSh nav`. Buffer pools unchanged |
| Deposit first mint, `S = 0` | `checkedAdd64 nav amount` | same code, `nav` saturated: still `ArithmeticOverflow` once `I + F + amt ≥ 2^64` |
| `navQuote` kind 0 (IM:1061) | `Query.add` (checked) | `pure (satAdd64 ins fronted)` |
| `requestNav` kind 0 (IM:1070) | `checkedAdd64` | `satAdd64` |

**Saturation semantics match Core exactly:** same comparison form, same constant, same `I`/`F` order. In the bytes it is
`mov r, −1; sub r, F; jlt r, I → MAX`.

### 1b. Who gains or loses

**RequestWithdraw.**
- **At request:** `exitCap = floor(req · min(I+F, MAX) / S)`. In 677ca71 the request reverted, so every saturated
  request that now succeeds is a pure gain for the requester.
- **At Withdraw:** `payout = min(floor(burn·I_w/S_w), floor(burn·exitCap/pending))`, cash only. Because `I_w ≤ MAX`,
  saturation can bind only if `I_w/S_w > MAX/S_r`. That requires other LPs to net-burn shares between request and
  withdraw (`S_w < S_r`) **and** `I` to rise afterwards: fronted value repaid into `I`, or a permissionless Core
  `DepositInsurance`.
- **Loss bound:** in that case the exiter receives at most `floor(burn·(I_r+F_r − MAX)/S_r) + 1` atoms (the +1 is
  floor rounding) less than an unsaturated cap would give. The difference stays in the pool (remaining LPs gain it).
- **Context:** the unsaturated cap also binds in that scenario by design ("later yield is capped"). Only the slice above
  `u64::MAX` is saturation-specific. In the #238 scenario `I + F − MAX ≈ 2.9·10^7` atoms against `NAV ≈ 1.8·10^19`.
- **`nav ≥ insurance`:** proved as `satAdd64_ge_left` (IC:93). It is a standalone lemma with no consumer, so "the cap
  never undercuts the request-time cash payout" is true but not stated as a theorem about the cap.

**Deposit.**
- **Below 2^64:** bit-identical to 677ca71.
- **At or above 2^64:** `minted = floor((amt>>>1)·S / ceil((I+F)/2)) ≤ floor(amt·S/(I+F))` (`half_mulDiv_le`, AIS:94), so
  incumbents are **never diluted**. `amt >>> 1` drops one whole atom of the priced amount when `amt` is odd. The
  denominator rounding is relative 2^−64, and the final floor costs under 1 share. So the depositor loses about 1 atom
  plus under 1 share (under 1 atom of value per share when `S ≤ I + F`). The pool keeps the difference, and the
  depositor's `minShares` slippage bound still applies.
- **Why this matters:** #238's proposed fix (saturate only) would have priced the mint on `navSat < I + F` and
  **over-minted**, diluting incumbents. 032604b avoids that.
- **Front cap:** it uses `navSat`, so it is at least as strict as the true-sum check. A deposit could be refused with
  `invalidParams` only if `F > floor(MAX·bps/10⁴)`, where 677ca71 reverted anyway. The proof states the weaker
  true-sum inequality.
- **First deposit (`S = 0`):** still `ArithmeticOverflow` when `I + F + amt ≥ 2^64`, saturated or not. That is the same as
  677ca71. It affects only the first-ever deposit into a pool (dead shares keep `S > 0` afterwards), so it is not a
  DoS of existing LPs. The commit's "cannot DoS … Deposit" holds for `S > 0` only.

**Events.**
- `log64 EVT_INS_DEPOSIT amount minted newTotSh nav` (IM:632) now logs `navSat`, so indexers see `u64::MAX` rather than
  the true `I + F`.
- Event 55 (request) logs `exitCap`, which is computed from `navSat`.
- Event ids and arg positions are unchanged.

**Liveness evidence.**
- **Request:** proved forward (`request_enabled` / `price` with `navFit` gone, plus `nav_ok_overflow_saturates`).
- **Deposit:** backward specs only. Its liveness in the saturated region rests on upstream's LiteSVM test
  `boring_98_issue238_saturated_ins_nav_overflow`, which was **not run here**.

**Reachability on r16:** r16 mainnet still runs 85709e4's checked adds. Reaching `I + F ≥ 2^64` needs quote-mint cash
on the order of 2^63 atoms, so it is not reachable for a 6-decimal stablecoin.

### 1c. "Astra fixes"

These are the 677ca71 follow-ups from our REVIEW-677ca71. All three are proof-only, with no program edit in Op 2
(Withdraw bytes identical, §3):
1. **`Entry.distinct` removed** and derived as `Entry.pool_ne_rec` (§2b).
2. **`handleWithdrawK_minPayout_enforced` restated with conjuncts added only:**
   - `plan.newRecSh = curSh − burn`, `newMin`, `newPending`, `newReqSlot`, `newUnlock`, `newCap`, each as an
     entry-state formula;
   - `0 < payout →` the 4 writable flags and token program ∈ {SPL, Token-2022}.

   This restores what our §1e noted as dropped.
3. **Unused `fits_of_ge` / `fits_of_eq`** removed.

There is no check-order, error-code or event change. The Op 2 error-precedence difference from 677ca71 (`ix.len < 9`
after the dup markers) is **unchanged**.

## 2. Proofs (Q2)

### 2a. `navFit`

- **Removed:** the `RequestReady.navFit` field. `nav_ok` (IC:185) now has no `fits` argument.
- **New:** `nav_ok_overflow_saturates` (IC:196): if `2^64 ≤ I + F`, then `(navQuote 0).eval = .ok MAX`.
- **`navRec` (IC:75)** now saturates. Under the old premise it equals the old `I + F`, so every theorem that consumed
  `RequestReady` is **strictly stronger**:
  - `price`, `request_enabled`, `request_forward`;
  - `ins_buf_request_withdraw_exists`, `ins_buf_request_matures_after_delay`, `ins_buf_cancel_and_rerequest_exists`;
  - `delayed_settlement`, `delayed_settlement_of_ledger`;
  - the four `Promise6ProgCompiledRefinement` users.
- **No new premise.** `capFit` (`floor(req·requestCash/S) < 2^64`) stays. It is implied by `req ≤ S` but not derived.
- **The deposit side** drops the `ins + fronted < 2^64` conjunct from `depositGate%` / `depositRun` / `Kit.depositK_run`.
  It described the removed overflow rejection, so it is now false by design. The pricing is stated over the
  **true** Nat `I + F` (§4).
- **Not touched:** the vault's analogous `navFit` premises (`PromiseVaultPayFwd.lean:121`, `equity + pnl < 2^64` on
  `vault_request_withdraw_exists` / `delayed_settlement`) belong to PercolatorVault's checked add, which is outside
  #238.

### 2b. `Entry.distinct` (our #232 caveat 2)

- **Removed from `Entry`.** `Entry.pool_ne_rec` (WFWD:1339, private) proves `readPubkey start (keyPtr (b.slotPtr 0)) ≠
  readPubkey start (keyPtr (b.slotPtr 1))` from:
  - a `TxSlotBundle` built from `Entry.nd`;
  - `AccountImage.of_input` for slots 0 and 1;
  - `Entry.poolLen` (≥ 168) and `Entry.record` (= 136).

  Equal keys would mean the same account, hence equal sizes, which is a contradiction.
- **Docstring inaccuracy:** the docstring at WFWD:327 says "derived … from `poolMagic ≠ recMagic`". The proof uses
  sizes, not magics. The result is the same.
- **Used in** `linked_withdraw`, `linked_withdraw_of_ledger` (and, through `Ready`, the delayed pair). The ledger-derived
  results are back to their e0db2ac premise set.
- **`paying_withdraw_reaches_core` / `paying_withdraw`** now take `distinct` as an explicit hypothesis. That is honest:
  at the bare `Entry` level it is not derivable. Their only callers are the two `linked_*` theorems, which discharge it.

### 2c. What did not change

- **`verify_cpi` / `ledger_cpi` / `protects_cpi`:** still zero uses. The paying path is still the raw
  `paying_withdraw_reaches_core` unfold, so `after_ok` / `after_req` are neither discharged nor assumed.
- **Not added:** no `splTransfer` link, and no `run_error`-based `handleWithdrawK_rejects_below_minPayout` corollary
  (our 2b ask).
- **#228:** gaps 1 (instant pools, payout > 0) and 3-6 unchanged. No `withdraw_enabled` iff and no
  `withdraw_zero_checked`.
- **PROOFS.md overclaims** still present: "zero account reads in `withdrawAfter`" (PROOFS:1611), and "instant pools"
  for `withdraw_zero_*` (:1618, :1622, INVARIANTS:296).

### 2d. LOC

- **Verify** grows +373 / −125 = **+248 → 45,294**. By file: AIS +167, IC +21, WFWD +19, CompBackward +28, AISM +10,
  Lp +3.
- **About 90 lines are hand-rolled `bind_ok_iff` / `loadU64_ok_iff` chains** replacing `svm_symexec` in
  `depositNavOfRun` / `mintOfRun`. The drop of the `StackStep` / `CfgEq` / `SymFrame` outputs is a simplification, but
  the hand peel is slop (§6).
- **Program:** +24.

## 3. ELF (Q3)

| | Size | sha256 | Source |
|---|---|---|---|
| 677ca71 | 28,808 B | `4064730e7a9c570b5dd0b3a95879279d18ddf53893fdc15670c65e584ccbaacb` | `build-tree/frozen-677ca71/insurance_module.so` |
| 032604b | **29,352 B** | **`d7bb33e107f13d1e366bbfb612ba0a8fa9a19d328720810e5bd19122e98bcba4`** | `build-tree/bc2a0c6/src/build/` (HEAD 032604b, autobuild 07:30Z, `elf-032604b-strict.log`: CERTIFIED, `ELF-DONE`); equals the new pin (`TypedCertifiedInsuranceModule:13-14`, `TypedCertifiedIndex`) |

I did not build either ELF.

**Size.** `.text` grows 0x6f38 → 0x7158 (+544 B = +68 slots). That is 3460 → 3530 disassembly lines (+70), because
two 2-slot `lddw` (error 24) were removed.

**Method.** `llvm-objdump -d` with relative call / branch immediates normalised, plus a `SequenceMatcher` hunk list.

| Region (old idx → new idx) | Change |
|---|---|
| 218-231 → 218-232 | `requestNav`: `ldx F; add; jle` + `lddw 0x18_0000_0000` (error 24) **→** `mov −1; sub F; jlt → mov −1` (saturate); returns the value in `r0`, no error slot |
| 604-650 → 605-643 | Op 4 caller: the `requestNav` error-propagation branch is gone (−8 insns) |
| 1876-1903 → 1869-1896 | `depositNav`: the checked add and its error-24 exit become the same saturate pattern; the `mulDiv64 nav, maxFrontBps, 0x2710` front cap and the `0x67` (103 = `invalidParams`) exit are unchanged |
| — → 1899-1971 | **new `depositMintShares`** (72 insns): `jeq kind, 0`; reload `[m+0xb8]` (I, 184) / `[m+0x168]` (F, 360); `mov −1; sub F; jlt I`; halfDen = `rsh I,1 + rsh F,1 + ((I&1)|(F&1))`; `rsh amount,1`; `call mulDiv64`; else `call mulDiv64(amount, totSh, nav)` |
| 2053-2456 → 2118-2526 | Op 1 handler: the mint call site plus stack-slot / cursor-call reordering. Opcode multiset over the window differs only by +3 stack loads, +2 stack stores and one extra frame-offset `add64` |
| 2501 → 2571 | one more Op 1 stack-offset line |
| everything else | identical after call-offset normalisation: Op 0 / 2 / 3 / 5, entrypoint, `cpiWithdrawInsurance`, PDA helpers |

**Conclusion.**
- **ABI:** unchanged.
- **Op 2 (Withdraw) bytes:** identical to 677ca71 up to call offsets, so the 677ca71 error-precedence note and the
  #234 guard order still hold.
- **Behaviour:** the only change is #238's: no error 24 from the `I + F` add in Op 1 / Op 4, plus the half-precision
  mint above 2^64.
- **Deployment:** r16 mainnet still runs 85709e4 (`6602dad3…`, 28,056 B, checked adds).

## 4. Ledger (Q4)

**Checker before the review:**

```
LEAN_REPO=/home/ubuntu/build-tree/read-bec5e1c scripts/proof-ledger-check.sh origin/main   (origin/main = 032604b)
LEDGER 032604b: 20 same, 11 changed, 22 missing-unreviewed, 178 replaced-ok, 529 replaced-WEAKER
```

All 33 moved rows are review-stale through the changed defs. For each pinned replacement, I compared statement text,
ctx and `explain_tdeps` between 677ca71 and 032604b (`proof_ledger` index, both revs):
- **Statement text and ctx:** identical for every replacement except `handleWithdrawK_minPayout_enforced`
  (insert-only, STRONGER kept).
- **`tdeps` changed:** `handleDepositK`, `depositNav`, `navQuote`, `requestNav`, plus new `satAdd64` /
  `depositMintShares`. Also `InsPoolStep` (2 trace rows), `DepositPricing` (`tx_insDeposit_refines_gen`), and
  `RequestReady` / `navRec` / `Entry` (request and payment rows).

| Group | Rows | Verdict |
|---|---|---|
| Payment (`linked_withdraw_of_ledger` / `delayed_settlement_of_ledger`) | 10 | **WEAKER kept.** Two assumed premises are gone (`Entry.distinct` is now derived, `navFit` dropped), and the statement text is the same. The e0db2ac residual (instant pools with payout > 0, conclusion gaps, ELF / entrypoint level, delayed path on `next`, `CoreLedger` assumed) and the missing `verify_cpi` still hold. The 677ca71 `_DIST` "assumed" note is replaced |
| Deposit | 8 | **Kept** (EQUIVALENT ×6, STRONGER ×1, trace EQUIVALENT ×1). See below |
| Request / close / cancel | 13 | **Kept.** The forward request replacements are strictly stronger (no `navFit`, saturated quote). The backward ones are not `type_of%` and have identical text: `compiled_requestWithdraw_locks_timer` states `∃ nav, nav ≤ I + F ∧ exitCap = floor(req·nav/S)`, a bound that was already an inequality at 677ca71 and is now discharged by `min_le_left` (AIS:1722), and `…mismatched_marketId_zero_cap` / `…live_binds_marketId` / `…requires_delay` don't mention nav. Close / cancel reach the changed defs only through `dispatch` |
| `entry_ok_iff` (ELF) | 1 | **Kept.** Re-pin to 29,352 B / `d7bb33e1…`, which equals our autobuild |
| `handleWithdrawK_minPayout_enforced` | 1 | **STRONGER kept** (conjuncts added only) |

**Deposit rows, hand-diffed.**
- **Tool gap:** `compiled_deposit_pricing_and_cpi`, `compiled_insDeposit_refines_insPoolStep` and `depositSpec_of_run` are
  stated as `type_of% ((depositRun …) …)`. The tool fingerprints only that wrapper text, and the private theorem
  `depositRun` is not a def, so its statement change is invisible. The rows were flagged anyway, through
  `handleDepositK`.
- **The real statements changed** (AIS:485-498, `Kit.depositK_run` AIS:274-287, `DepPostBody`, `DepositPost`):
  1. **Removed:** the `ins + fronted < 2^64` conjunct. It was a consequence of the old overflow rejection, which was
     removed on purpose.
  2. **Minted:** stated exactly, piecewise over the **true** Nat `I + F`. It is `(amt·S)/(I+F)` below 2^64 (identical
     to 677ca71) and `((amt/2)·S)/((I+F+1)/2)` above, plus `minted ≤ (amt·S)/(I+F)`. `DepositPost` uses
     `insDepositMint65Nat`.
  3. **`InsPoolStep.deposit`** (AISM:126) is widened from `S + amt·S/(I+F)` to any `m ≤` that. Consumers
     (`ins_step_no_dilution`, `ins_step_admissible`, `moduleBufStep_conserves`, the witness trace) only need the
     upper bound. ∀-trace theorems (no-dilution, `ins_lp_share_conservation*`) are at least as strong, the exact
     mint stays in `DepPostBody`, and no depositor-side lower bound was ever stated at trace level.
- **Verdict:** equal content in the region where 677ca71 succeeded, plus new coverage above 2^64. Kept.

**Restored:** none.
- `navFit` appears in no row's reason (`grep navFit replacements.tsv` → 0).
- The 10 payment rows are WEAKER for e0db2ac reasons unrelated to `navFit` / `distinct`.
- The minPayout-rejection row still needs the `run_error` corollary (§2c).

**Checker after the review:** **20 same, 0 changed, 0 missing-unreviewed, 201 ok, 539 WEAKER**. The selftest passes.

**Files:**
- `make_replacements.py`: new section "677ca71..032604b".
- `replacements.tsv`: regenerated at 032604b. The reviewed_at column and header are re-stamped for all rows, as on
  every regeneration.
- `ledger.tsv`: unchanged.

**LOC:** Verify is 45,294 (+248).

### 4a. Ledger tool gap (`type_of%`)

`Index.deps` resolves only definitions. A statement of the form `type_of% (thm …)` therefore fingerprints the wrapper
text and nothing about `thm`'s statement (or the scoped macros it uses, such as `depositGate%`).
- **Here:** harmless, because the rows were flagged through `handleDepositK` in the closure.
- **Where it would bite:** a proof-only restatement of `depositRun` with no def change would pass silently.
- **Fix, not done here:** follow theorem names inside `type_of%` (hash their statement text and recurse into their
  deps). That changes fingerprints, so it needs `refresh-ledger` plus a re-pin, like the 677ca71 §4a fix.

## 5. #238 and AnTT (Q5)

### 5a. Is #238 fixed?

**Yes.**

| #238 item | Status |
|---|---|
| `navQuote` / `requestNav` checked add → RequestWithdraw `ArithmeticOverflow` | **Fixed**: saturate (§1a), bytes confirm (§3), forward request theorems no longer need `navFit`, `nav_ok_overflow_saturates` |
| `depositNav` checked add → Deposit `ArithmeticOverflow` | **Fixed for `S > 0`**, with a non-dilutive mint (better than the issue's proposed fix, which would over-mint). The first deposit (`S = 0`) still overflows when `I + F + amt ≥ 2^64`, the same as before and not a DoS of existing LPs |
| "saturated nav never below `mkt.insurance`, so the cap never undercuts the cash payout" | True: `satAdd64_ge_left`. At fixed `S` the cap ≥ any live payout. A narrow case (`S` shrinks, then `I` rises) clips at most `floor(req·(I+F−MAX)/S) + 1` (§1b) |
| `RequestReady.navFit` unguaranteed premise of the 5 theorems | **Dropped** from all 5 (and from `price` / `request_enabled` / `request_forward`) |
| Regression | `boring_98_issue238_saturated_ins_nav_overflow` (LiteSVM; not run here) |
| Deployment | r16 bytes keep the checked adds, which is only reachable with roughly 2^63-atom quote cash. Fixing it needs a new round, since the upgrade key is burned |

### 5b. What AnTT must change to follow (read-only; nothing edited)

**Saturating expression, byte-faithful to lean** (`a > MAX − b`): Prog-level
`ite (vlt (bin osub (lit 18446744073709551615) (loc B)) (loc A)) (set N (lit 18446744073709551615)) (set N (bin oadd (loc A) (loc B)))`.
`ite (noCarry A B) (set N (A+B)) (set N MAX)` is equivalent in value.

**svm-antt** (`build-tree/svm-antt` @ 7885be4; the `-sbf` / `-rt` / `-opt` / `-core` copies need the same edits where
they carry these lines):

| File:line | Now | Change to |
|---|---|---|
| `src/sBPF/Ins.antt:162-164` (`navZ`, RequestWithdraw) | `req (noCarry (loc L_A) (loc L_B)) E_OVERFLOW, set L_NAV (bin oadd …)` | the saturating `ite` into `L_NAV`. `requestP`'s cap `mulDivF` is unchanged |
| `src/sBPF/InsFull.antt:66-67` (deposit kind 0) | `req (noCarry (loc 8) (loc 9)) E_OVERFLOW, set 7 (bin oadd (loc 8) (loc 9))` | the saturating `ite` into loc 7. The front-cap `mulDivF 7 17 18 19` / `req (vle 9 19) E_PARAMS` is unchanged (it now reads the saturated loc 7) |
| `src/sBPF/InsFull.antt:75` (mint, `S > 0`) | `mulDivF 4 6 7 10 E_OVERFLOW` | `ite (vand (veq (loc 1) 0) (vlt (bin osub MAX (loc 9)) (loc 8))) (seqs [set t1 (bin oadd (bin oadd (bin oshr (loc 8) 1) (bin oshr (loc 9) 1)) (bin oor (bin oand (loc 8) 1) (bin oand (loc 9) 1))), set t2 (bin oshr (loc 4) 1), mulDivF t2 6 t1 10 E_OVERFLOW]) (mulDivF 4 6 7 10 E_OVERFLOW)`, using free scratch locals. Lean reloads `I` / `F` inside `depositMintShares`, which gives the same values since there is no write in between |
| `InsFull.antt:74` (first deposit) | `req (noCarry (loc 7) (loc 4)) E_OVERFLOW` | unchanged (lean still overflows, on the saturated nav) |
| Deposit event | `log5 52 … (loc 7)` | unchanged code; it now logs the saturated nav, as lean does |

**percolator-antt** (`build-tree/percolator-antt-core` @ 08c9640, `src/Ins/`):
- **`Module.antt:107-108` `dNav`:** kind 0 becomes `min (I + F) (U64 − 1)` (saturated). Keep a separate `tNav = I + F`
  for pricing.
- **`Module.antt:112` `minted`:** needs the true NAV. For `S > 0` it becomes
  `cond (ltb tNav U64) (amt*S/tNav) ((amt/2)*S/((tNav+1)/2))`. Thread `tNav` through `newTotal` (:115) and the
  deposit effect (:166-172).
- **`depositChecks` (:145-155):**
  - drop `:145` (`ltb nav U64`);
  - `:146` / `:147` keep the saturated `nav`;
  - `:151` (`nav + amt < U64`, first deposit) keeps the saturated `nav`;
  - `:153` `mulDivOk amt S nav` becomes the piecewise `mulDivOk (amt/2) S ((tNav+1)/2)` above 2^64;
  - `:155` uses the new `minted`.
- **`requestChecks` `:323`:** drop `(not (live && eqb k 0) || ltb (dNav …) U64)`. `reqNav` (:303) / exitCap (:332)
  then use the saturated `dNav`.
- **`Promises.antt:197`:** the front cap may stay on the saturated `nav`, or be weakened to the true sum (lean proves
  `F·10⁴ ≤ (I+F)·bps`).
- **`Promises.antt:199`:** state `0 < S → minted · tNav ≤ amt · S` against the **true** `I + F`, to keep the
  no-dilution promise at full strength. The model's `minted*nav ≤ amt*S` with a saturated `nav` would be weaker than
  lean.

## 6. Slop / weakening / trust

**Build:** our autobuild compiled it (`PROOF-EXIT=0`, header). `grep` over the `+` lines of `git diff 677ca71 032604b --
Percolator` finds no `sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` / `extern` / `unsafe` /
`opaque`. Other `type_of%` replacements (the withdraw `withdrawalRun` / `withdrawalKRun` / `txWithdrawalRun` family)
sit in untouched hunks.

- **6a. Duplicate lemma.** `satAdd64_toNat` is proved twice: privately in AIS:38 and publicly in IC:78. `satAdd64`
  is also now defined three times (InsuranceModule, PercolatorVault, RewardModule); one shared def plus its `toNat`
  lemma belong in a common module (or lean-svm `Scalar.satAdd`).
- **6b. Hand peels.** `depositNavOfRun` / `mintOfRun` replace `svm_symexec` with about 90 lines of
  `bind_ok_iff` / `loadU64_ok_iff` steps. If `svm_symexec` could not handle `satAdd64`'s `if`, a simp lemma
  `satAdd64 = ite …` would be the lean-svm fix.
- **6c. Unused lemma.** `satAdd64_ge_left` is documented as the "cap never undercuts cash" fact, but it has no
  consumer. A theorem tying `exitCap ≥ floor(req·I/S)` at request time would make the claim real.
- **6d. Docstring.** WFWD:327 says `distinct` is derived "from `poolMagic ≠ recMagic`", but `Entry.pool_ne_rec` uses
  data sizes.
- **6e. Still open from 677ca71:** PROOFS.md overclaims (§2c), `verify_cpi` unused, the duplicated `withdrawQuery`
  unfolds, the hand Scalar triples, no `withdraw_zero_checked`, and the Op 2 error precedence vs AnTT.
- **6f. Tool gap** `type_of%` (§4a).

**Distinct new findings to file:** none. §1b's clipping is bounded, only reachable above 2^64, and strictly better than
677ca71's revert. §6 items are presentation / slop (memory: user-action gaps only).

## 7. Suggested comments (for the user to post, if they choose)

### #232

> 032604b (#238 saturation + the 677ca71 follow-ups).
>
> **What landed:**
> - **Caveat 2 is closed.** `Entry.distinct` is no longer a field of `Entry`. `Entry.pool_ne_rec`
>   (`PromiseInsBufWithdrawFwd.lean:1339`) derives pool key ≠ receipt key inside `linked_withdraw(_of_ledger)` /
>   `delayed_settlement(_of_ledger)` from the slot bundle plus pool size ≥ 168 vs receipt size 136.
>   `paying_withdraw(_reaches_core)` take it as an explicit hypothesis, which is the right level. Nit: the docstring
>   at :327 says "from poolMagic ≠ recMagic"; the proof uses sizes.
> - **`handleWithdrawK_minPayout_enforced`** regains the full receipt plan and the `payout > 0` CPI gates. It is
>   insert-only, so strictly stronger.
> - **#238:** `RequestReady.navFit` is gone, `navRec` saturates, and `nav_ok_overflow_saturates` is added.
> - **ELF:** 29,352 B `d7bb33e1…bca4`, equal to our local build. The diff is confined to `requestNav` / Op 4 /
>   `depositNav` / new `depositMintShares` / the Op 1 call site. Op 2 bytes are identical up to call offsets, and the
>   ABI is unchanged.
> - **Ledger:** 33 rows re-pinned, 0 restored, 0 weakened. Verify +248 (45,294).
>
> **Still open from the 677ca71 list:**
> 1. `verify_cpi` / `ledger_cpi` / `protects_cpi` have no use. The paying path is still the raw unfold, so
>    `after_ok` / `after_req` are neither discharged nor assumed, and there is no `splTransfer` link.
> 2. 2b: the `run_error` corollary restoring `handleWithdrawK_rejects_below_minPayout` was not added.
> 3. The duplicated `withdrawQuery` unfolds and the hand Scalar triples remain. New: `satAdd64_toNat` is proved twice
>    (`AbstractInsuranceSpecs.lean:38`, `InsuranceContract.lean:78`), and `depositNavOfRun` / `mintOfRun` are now
>    about 90 lines of hand `bind_ok_iff` peels.
> 4. PROOFS.md still says "zero account reads in `withdrawAfter`" (:1611) and "instant pools" for `withdraw_zero_*`
>    (:1618/:1622).
> 5. There is still no `withdraw_zero_checked` and no ExitStep consumer.
> 6. Op 2 error precedence (short ix + duplicate → 109) is unchanged.
>
> (Review: percolator-cli proof-ledger/REVIEW-032604b.md.)

### #235

> 032604b: no change relevant here. It is the Deposit / Request NAV saturation (#238), and the Op 2 bytes are
> identical to 677ca71 up to call offsets. `withdraw_bounded` / `unguardedWithdraw_not_bounded` are unchanged, and only the unused
> `fits_of_ge` / `fits_of_eq` helpers were removed. The 677ca71 status stands: the model is unchanged, the paying path
> is not on `verify_cpi`, the `withdrawAfter` pool reads sit outside `Bounded`, and the other handlers are untouched.

(Optional; posting nothing on #235 is also fine.)

### #228

> 032604b:
> - **Premise reductions.** `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger` no longer assume
>   `Entry.distinct`. It is derived via `Entry.pool_ne_rec` from the slot bundle and the pool / receipt sizes.
>   `delayed_settlement_of_ledger` (the only one of the two that takes `RequestReady`) also no longer assumes
>   `RequestReady.navFit` (`I + F < 2^64`, #238). Both are back to their e0db2ac premise set, and the delayed one is
>   now one premise lighter than that.
> - **Gaps 1, 3, 4, 5 and 6 are unchanged.** `Entry.queued` still requires delay > 0 for positive payouts. There is no
>   unfolded `withdraw_enabled` iff and no ELF link for the zero path.
> - **Ledger:** the 10 rows stay WEAKER.
>
> (Review: percolator-cli proof-ledger/REVIEW-032604b.md.)

### #238

No draft: it is a third-party issue, already closed by 032604b. The facts for the user are in §5a.

## 8. Verdict

1. **Q1.**
   - `I + F` saturates at `u64::MAX` in `depositNav`, `navQuote` and `requestNav`, with Core's exact expression.
   - Cash payouts are never undercut at fixed `S` (`navSat ≥ I`, and `I` is a u64). A narrow case (`S` shrinks, then
     `I` rises) clips the exiter by at most `floor(req·(I+F−MAX)/S) + 1`, kept by the pool. That is better than
     677ca71's revert.
   - Deposits above 2^64 mint at most the exact pro-rata amount, so there is no dilution. The depositor loses about
     1 atom plus under 1 share.
   - The first deposit still overflows, as before.
   - The "Astra fixes" are proof-only. Error codes, check order, events and ABI are unchanged, except that the
     Deposit / Request events now carry saturated values.
2. **Q2.**
   - **`navFit`:** dropped from all five named theorems and from the request kit.
   - **`Entry.distinct`:** derived, not assumed.
   - **minPayout theorem:** strictly stronger.
   - **Unchanged:** `after_ok` / `verify_cpi` / #228 gaps 1, 3-6 / the `run_error` corollary.
3. **Q3. The ELF is 29,352 B `d7bb33e1…bca4`**, equal to the local autobuild. The objdump diff touches only Op 1 / Op 4
   and the NAV helpers. Op 2 is identical.
4. **Q4. Ledger: 33 rows re-pinned, 0 restored, 0 weakened**, giving 201 ok / 539 WEAKER. Verify is +248 = 45,294.
   The tool misses `type_of%` targets (§4a).
5. **Q5. #238 is fixed** (source, bytes, proofs and a regression test). Comments are drafted for #232 / #235 / #228.
   The AnTT edits are listed in §5b.

## Files

- `proof-ledger/REVIEW-032604b.md` (this file).
- `proof-ledger/make_replacements.py` (section "677ca71..032604b").
- `proof-ledger/replacements.tsv` (regenerated at 032604b).
