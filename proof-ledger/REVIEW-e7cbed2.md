# REVIEW ae2be8a..e7cbed2 (04dff77 + e7cbed2, #266) + ledger re-pin at 43453b4 (#321 Reward cleanup)

Static review: `git show` / `diff` / `archive` of read-bec5e1c only. No `.so` is in the tree, so the new insurance ELF (28,744 B, `f452cbdc…`, 3,551 insns) is a pin only: unreproduced, strict build pending. Only `insurance_module.so` changes (`expectedElfSize` 28672 → 28744, sha `c4d66534…` → `f452cbdc…`); Core and the other pins are untouched, and Insurance is identical at 43453b4. Mainnet r16 (85709e4) keeps the bug and needs a new-ids round under the upgrade rule.

**(1) Fix.** `InsuranceModule.lean:787` `check (ixL == 9 || ixL >= 17) Err.invalidInstructionData`; `:788` `minPayout ← branch (ixL >= 17) (argAt 9) 0`. The check is inside `withdrawQuery`, after the signer, pool, receipt and owner checks and before `burn > 0`.
- Lengths < 9 fail first in `CpiUpdate2.run` (`ix.len >= 9`). Lengths 10..16 fail with builtin InvalidInstructionData (not Custom), but only once the accounts are valid: a bad owner still reports ownerMismatch first. Lengths ≥ 17 read `ix[9..17]` and ignore trailing bytes.
- Deposit is consistent: the same `9 ∨ ≥ 17` gate (`:520`, applied up front) and `minShares` read at ≥ 17 (`:546`). Vault `PercolatorVault.lean:1252` has the same up-front gate.
- No exact-length (`== N`) optional read remains in any program. The remaining optional tails read at `>= N`, a truncation-only class that is not a #266 finding: Core Op 11 `execPrice` at ≥ 18 (`TradeAndLiqOps.lean:152`; 10..17 B trades at mark), InitPool delay / kind at ≥ 26 / 27 (PDA seeds), InitMarket tails at ≥ 113 / 155 / 187, and the oracle tails.

**(2) Behaviour vs ae2be8a.** 9 B: unchanged. 10..16 B: was OK with floor 0, now InvalidInstructionData with no write; this is the only new rejection. 17 B: unchanged. ≥ 18 B: was OK with the floor ignored (#266), now 515 below the floor, else pays. No client of ours loses a valid tx: `insWithdraw` sends exactly 9 or 17 B (`src/lean/insurance-module.ts:189`), all ~30 scripts / lean-devnet senders go through it (only `lead3.ts` W2 builds 18 B by hand), and no Lean program CPIs into Insurance Op 2.

Smoke (lead3 setup on fresh ids: $10 deposit, burn half, payout ≈ $4.9995; control ELF `c4d66534` vs new `f452cbdc`; assert no write on every reject), shown as control / new:
- 9 B: OK / OK. 8 B: InvalidInstructionData / InvalidInstructionData.
- 16 B (burn + 7 zero bytes): OK / InvalidInstructionData.
- 17 B: min 2^63 gives 515 / 515; min = payout gives OK / OK.
- 18, 25, 32 B: min 2^63 gives OK, paid (bug) / 515; min ≤ payout gives OK / OK.

**(3) Promises.** Audit `WithdrawCashOnlyAndBounds` (`Audit/InsuranceCpi.lean:263,276`) concludes, on success, `ix.size = 9 ∨ 17 ≤ ix.size` and `17 ≤ ix.size → ix[9..17] ≤ payout`. `WithdrawRejectsInvalidCall` (`:353,355`) adds the reject disjuncts `ix.size ≠ 9 ∧ ix.size < 17` and `17 ≤ ix.size ∧ insWithdrawPayout < ix[9..17]`, each giving `insCpiOk = false` with the accounts unchanged. So "payout ≥ minPayout or reject" is now stated for every length.
- Caveats: the Audit pins no error code (only the 3 new `#guard`s at `Abi/InsuranceCpi.lean:254`, and Verify `handleWithdrawK_rejects_below_minPayout` = 515); it runs on the unlinked `runInsCpi`; the NV witnesses only the 18 B padded reject, with no Audit witness for 10..16 B. Audit 824 / Impl 826.
- Verify `PromiseCompBackwardSafety.handleWithdrawK_minPayout_enforced` (`:67`): the only change is the floor conjunct, `if ix.len == 17` → `>= 17`. STRONGER: equal at 17 B, a real floor instead of 0 above. It still does not conclude the length gate. 04dff77 alone had left it at `== 17` (true, but weak).

**Ledger** (`make_replacements.py 43453b42`). Before, with the ae2be8a pins: e7cbed2 18 / 11 / 45 / 173 / 513 and 43453b4 18 / 11 / 54 / 173 / 504. After: **18 / 0 / 0 / 213 / 529**; 65 rows re-pinned, verdicts and pin names unchanged.
- #266: 66 drifted pins. 65 have identical statement and ctx, with only `InsuranceModule.withdrawQuery` and the ELF pin changed under them; no pin reaches the changed spec defs `withdrawMinPayout`, `WithdrawEnabled.ixLen` or `Kit.WithdrawReadFacts.minEq`. The 9 vault pins also reach `PercolatorVault.withdrawQuery`, whose hash is unchanged.
- Genuine statement change: `minPayout_enforced`, STRONGER, verdict kept. I also corrected the reason text of `rejects_below_minPayout` (EQUIVALENT): 515 now holds for ≥ 17 B.
- #321: 4 Reward pins (`claimQuoteForwardLiveness`, `rewardLedgerReachable`, `feeFundedStartEpochViaCoreNV`, `feeFundedLifecycleViaCoreNV`) have their named Props restated through definitionally equal helpers (`ClaimBudget` = the same 5 conjuncts, `runRewardWithCpi … [core]` = `runRewardLinked`, `coreLinkedCpiRuntime` = `rewardCoreLinkedCpi`). These are EQUIVALENT, and all 9 rows stay WEAKER.
- Strict restores: 0 (5 changed public theorems vs 529 WEAKER baselines; control 17 / 17).
- Build gate: no pin imports `Verify/Simd0460Safety.lean`. `wStart_exec` and `openRewardDbTrace_full_lifecycle_witness` (both WEAKER) pin theorems in modules that import `Reward/Proofs/RewardCrossFwd.lean`.
- Tracks: `insurance-track.tsv` +e7cbed2 (826 / 811 / 824 / 805, 32 guards, Proofs 29124); `track.tsv` +43453b4 (5833 / 809).

**(4) #266: CLOSED** in code and spec, exactly as asked (reads at ≥ 17, 10..16 B rejected). Pending: the strict build plus reproduction of `f452cbdc`, the devnet A/B above, and a new-ids deploy for mainnet.

**(5) Suggested comment.**
> Verified 04dff77 + e7cbed2 (static). Op 2 now rejects 10..16 B with InvalidInstructionData (`InsuranceModule.lean:787`) and reads minPayout for every ix.len ≥ 17 (`:788`), so the padded 18 B repro fails 515 and pays nothing. The Audit `WithdrawCashOnlyAndBounds` / `WithdrawRejectsInvalidCall` and the Verify `handleWithdrawK_minPayout_enforced` state the guard for ≥ 17 B, with an 18 B witness and #guards for 17 / 18 / 10 B. Deposit was already consistent, and no exact-length optional read remains. Fixed for new deployments; the live r16 module needs a new-ids round. Closing stands.
