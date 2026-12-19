# Proof-ledger review: 362edcb → 5803a0d (lean-svm 955345a, unchanged)

One upstream commit: **5803a0d** "Auto-clear 0-cap counterparty leg on full close and prove forward sweep (Closes #237)".

- **Program:** `Percolator/Core/Kernels.lean` +38 / −12, all inside `bilateralReduceCore`.
  `git diff 362edcb 5803a0d --stat -- Percolator ':!Percolator/Verify'` lists only this file. `lake-manifest.json` is
  unchanged.
- **Proofs:**
  - `PromiseCoreKernelFwd.lean` +301 / −65 (981 → 1,217 lines):
    - `remCap_step` / `remCapBoth` are replaced by `remRed_unreduced`;
    - new in §11: `legCloseCap_fwd`, `sweep_preserves_oi_le_raw`, `sweepRed`, `sweepStep_fwd`, `sweepRed_le`,
      `sweepRed_inv`;
    - `bilateralReduceCore_full_close_fwd` is restated with the swept reds;
    - new: `bilateralReduceCore_full_close_sweeps_zero_cap`;
    - `witness_236_adl_full_close` is strengthened to state the post-state.
  - The Core pin changes in `TypedCertifiedCore.lean` and `TypedCertifiedIndex.lean`.
- **Docs:** PROOFS / INVARIANTS / AUDIT_CORE are anchor shifts, plus new text in INVARIANTS #14 and PROOFS §4.6.
- **Test:** `svm-runner/src/boring_tests.rs`: t97 now asserts the in-instruction clear, then a mode-0 opposite open and
  a mode-4 flip by the LP with no Op 13.

```
LEDGER 362edcb:  20 same, 0 changed,  0 missing-unreviewed, 201 replaced-ok, 539 replaced-WEAKER   (REVIEW-362edcb)
LEDGER 5803a0d:  20 same, 6 changed, 19 missing-unreviewed, 186 replaced-ok, 529 replaced-WEAKER   (before review)
LEDGER 5803a0d:  20 same, 0 changed,  0 missing-unreviewed, 201 replaced-ok, 539 replaced-WEAKER   (after; 0 restored, 0 weakened)
```

Date: 2026-12-19. This review is read-only:
- `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c` (fetched; nothing checked out);
- `gh api` reads of #236 and #237 (#237 has no comments);
- the ledger checker and indexer (`explain_tdeps` 362edcb → 5803a0d);
- a Python port of `sideCapAndRedU64` + `bilateralReduceCore`, comparing the old and new bodies (§1c);
- `llvm-objdump` (platform-tools v1.57) on two ELFs that were **already built locally** (§3).

No Lean was compiled and nothing was built. We did **not** run the LiteSVM tests (upstream reports 98/98).

Abbreviations:
- `K` = `Percolator/Core/Kernels.lean` at 5803a0d.
- `T` = `Percolator/Core/TradeAndLiqOps.lean` (unchanged).
- `KF` = `Percolator/Verify/PromiseCoreKernelFwd.lean` at 5803a0d.
- `TF` = `Percolator/Verify/PromiseCoreTradeFwd.lean` (unchanged).

## Result

**#237 is fixed in the program for the trigger it reported: a full close that leaves the AMM, or any counterparty, with
a 0-cap leg.**
- The leftover leg is now cleared in the same instruction, using the same market accounting as Op 13's ACTIVE path.
- The fix sits in the shared kernel, so it covers Op 11 mode 1, the mode-4 `cBoth` step, and Op 23 (which goes through
  the same `tradeCore` / `tradeNettedCore`).
- All three #237 symptoms go away, because after the close the AMM's slot is FLAT:
  - the mode-1 103;
  - the mode-4 hand-off 121;
  - the mode-0 open 121.

**Value moved:**
- The cleared leg has floor effective OI 0, i.e. less than 1 atom.
- Its raw is spread over the other holders on that side; oi is kept.
- Anyone could already do exactly this with Op 13 one instruction later.
- **No money gap.**

**New failure path:** one new conjunct, `rMkt ≥ rLeg`. It fails only off the raw-sum invariant.

**What is not done:**
- **Proof:** the new theorems are kernel-step theorems over a mid-run state.
  - `hInv` (the `K:921` require) and the free reds are **still assumed**, as in ea503af. **#236's reopen items 1–3
    stand.**
  - No theorem shows the follow-up fill against the AMM succeeding, which was #237's proof ask.
  - Upstream cites only the LiteSVM test for that.
- **Scope:** dust left by ADL itself (#192) is untouched.
  - An ADL event can still leave the AMM with a 0-cap leg on a live side.
  - The 103/121 blocking then still applies until someone sends Op 13.
  - Our keeper does not send Op 13 for such legs (§6).

## 1. Program change (Q1)

### 1a. The diff (`K:904-960`)

What changed in the new body:
- **New require (`K:916`):** `rMktL ≥ rLegL ∧ rMktS ≥ rLegS` joins the existing `rLeg ≥ red`.
- **Unchanged require, renamed (`K:921`):** the old `oi' ≤ raw − red` is now written over `rMkt0 = rMkt − red`.
- **Remainder step (`K:924-947`), for each side whose `rLeg' = rLeg − red > 0`:**
  - compute `cap = legCloseCap(rLeg', oi', rMkt0)`;
  - if the **other** leg also keeps raw: `require cap > 0` (103), as before;
  - else, if `cap == 0`: **`red' := rLeg`** (sweep the whole leg);
  - else: `red' := red`.
- **The rest uses the swept reds:**
  - `rMkt' = rMkt − red'`;
  - **a second `oi' ≤ rMkt'` require (`K:950`)**;
  - `deriveAdl`, the market writes, then `debitLegRaw(…, red')` for both legs.

**When the sweep fires.** All four conditions are needed:
- `requirePosRemEff = true` (only `tradeCore` mode 1 passes this, `K:1073`);
- the other leg reaches `rawBasis = 0` in this reduce;
- this leg keeps `rem = rLeg − red > 0`;
- `legCloseCap(rem, oi − qty, rMkt − red) = 0`.

If both legs keep raw, nothing changed: a 0-cap remainder is still refused with 103, and t97 still asserts this.

**Who it applies to.** It is not tied to "taker" or "LP". Whichever leg survives a full close of the other is swept if
its cap is 0, so:
- the AMM's dust after a trader's full close is swept;
- so is a taker's own 0-cap rest after a partial reduce that exhausts the LP. REVIEW-1f5b322 §1d called this case
  "self-dust", left for Op 13.

### 1b. Is it Op 13's ACTIVE path, exactly?

Compared with running the old reduce and then Op 13 on the leftover leg (`T:382`, `closeSingleLegSide` `K:495`):

| Item | 5803a0d sweep | Old reduce + Op 13 (ACTIVE) | Same? |
|---|---|---|---|
| Gate | `legCloseCap(rem, oi', raw0) == 0` | `oi' == 0 ∨ legCloseCap(rem, oi', raw0) == 0`. If `oi' = 0` the cap is 0 anyway, so the gates are equivalent. | yes |
| Side oi | `oi − qty`, with no extra reduction | kept | yes |
| Side raw | `rMkt − rLeg = (rMkt − red) − rem` | `raw0 − rem` | yes |
| ADL factor | `deriveAdl(oi', rMkt')` | `deriveAdl(oi', raw0 − rem)` | yes |
| Leg | `debitLegRaw(rLeg)`: raw 0, side FLAT, `activeLegs −1` | sets FLAT / raw 0, `activeLegs −1` | yes |
| `lockedMm` | `syncLegMargins`: FLAT gives `newMm = 0`, so the whole lock goes back to `capital` | same | yes |
| Slot freed | `freeLegIfEmpty` (`K:1086-1087`), after the spread | `freeLegIfEmpty` | yes, with the same condition (`pnl == 0 ∧ lock == 0`) |
| Settle | the trade's `settleAndRefreshLeg … false` (no bankrupt settle) | Op 13's settle allows bankrupt | **differs**: with `allowBankrupt = false`, a shortfall fails 112 `insufficientMargin` in `writeOffShortfall` (`K:700`) before the sweep. So the sweep settles exactly as any mode-1 full close does |
| WINDDOWN | ACTIVE accounting | Op 13's WINDDOWN branch: `oiRed = ⌊rem·oi'/raw0⌋ = cap = 0`; when `rem == raw0`, `cap = oi'` forces `oi' = 0`, so again 0 | yes, in effect |

**Freed slot.** `realizeWinnerPnl` can leave `posPnl > 0`, for example in WINDDOWN or when the realized pool is short.
In that case the swept slot stays active but FLAT. That is still enough for #237: the mode-0 side check (`K:989-990`)
and the hand-off check (`K:1108`) both accept FLAT.

### 1c. Our port (old 362edcb body vs new; mode 1, kernel arithmetic, no settle / spread / margin)

Scope:
- all `1 ≤ oi ≤ raw < 12` on both sides;
- every leg size `1 ≤ rLeg ≤ rMkt`;
- every `qty ≤ min(oi)`;
- reds from `sideCapAndRedU64`.

That is 825,539 states, of which 279,983 pass both `sideCapAndRedU64` calls.

| Check | Result |
|---|---|
| Success set old vs new | identical: 270,525 / 270,525 succeed. There are 0 new failures and 0 new successes. |
| Post-state differs | 4,096 cases. Every one is a sweep with cap 0, and the other leg is flat. |
| Equal to old reduce + Op 13 ACTIVE | 4,096 / 4,096 |
| Swept leg's effective OI | `rem·oi' < raw0`, i.e. under 1 atom, in 4,096 / 4,096 |
| Sweep with `oi' = 0` (whole leg on a dead side) | **0**. This cannot happen under the invariant: `qty = oi` would need `qty ≤ cap`, which forces `rLeg = rMkt`, so the leg snaps flat. |
| Second require `K:950` fails | 0 |
| Post-state with a 0-cap remainder | **0**. Mode 1 can no longer leave 0-cap dust. |

**Why `K:950` can never fail on a sweep.** This is upstream's `sweep_preserves_oi_le_raw`. With `rem ≥ 1` and
`oi' ≥ 1`, `rem·oi' < raw0` gives `rem + oi' ≤ rem·oi' + 1 ≤ raw0`, so `oi' ≤ raw0 − rem`. When `oi' = 0`, `rem ≤ raw0`
follows from the new `rMkt ≥ rLeg` conjunct, which is why it was added.

**Raw swept.** The raw amount is not bounded by 1. On a heavily ADL'd side, `rem` can be up to about `raw0/oi'`. The
value is bounded, though: the floor effective OI is 0 and the ceiling is 1 atom, and `settleAndRefreshLeg` has already
settled the PnL at the current K.

### 1d. New-risk checklist

| Question | Answer |
|---|---|
| Can it clear a non-dust leg? | **No.** It fires only when `⌊rem·oi'/raw0⌋ = 0`, i.e. the leg's floor effective position is 0. A dead-side whole-leg sweep is unreachable under the invariant (§1c). |
| Who gains / loses? | The swept holder gives up a sub-atom position whose PnL is already settled at mark, and gets its `lockedMm` back into free capital. The other holders on that side share less than 1 atom of extra effective OI: oi is kept, raw falls, adl rises. **This is the same transfer anyone can force today with permissionless Op 13** on that post-state, so there is no new value capability. |
| Consent | Op 11 needs both owners to sign. Under Op 23 the swept leg is the AMM's (or the taker's own). |
| OI ≤ raw | Kept: `K:921` is unchanged, and `K:950` is derived (above). |
| Raw sums / `activeLegs` | `rMkt −= red'` and `leg −= red'` stay paired. `debitLegRaw` decrements `activeLegs` once when the leg hits 0, the same as Op 13. |
| New error paths | Only the `rMkt ≥ rLeg` conjunct (103). It is unreachable while side raw = Σ leg raw. All refusals are still 103, so no code changed for any input. |
| CU | One extra `legCloseCap` (`mulDiv64`) plus a few compares on the one-leg-flat path. Static +42 instructions (§3). Not measured; on the order of tens of CU. |
| Partial reduces | Still refused 103 if either remainder would be 0-cap. Example: B closes 1 against an AMM short raw 3 on oi 4 / raw 6. **This is not new** (it was the same before 1f5b322), and it never blocks a full exit: closing the AMM's whole cap instead flattens the AMM leg by the `sideCapAndRedU64` snap. Mode 4 with `qty < min(caps)` hits the same refusal. |
| Mode 4: seller's own rest swept, then mode 0 | Example: long side oi 4 / raw 6, A long raw 3 (cap 2); the AMM short raw 1 on oi 1 / raw 1; A sells 2 in mode 4. `cBoth = 1`: the AMM snaps flat and A's rest is swept: `red = ⌈1·6/4⌉ = 2` leaves raw 1 with cap `⌊1·3/4⌋ = 0` at oi 3 / raw 4; then `rem1 = 1` finds both legs flat, so mode 0 makes **A short 1**. A wanted to sell only its own cap, and ends 1 atom past flat. Before 5803a0d this was 121. Our mode-4 port (all `oi ≤ raw < 10`, seller long, every `qty ≤` the seller's cap; kernel arithmetic, no fees or margin) finds: 0 new failures; 337 new successes; 487 within-cap sells that end short, **at most 1 atom** (`max_overshoot = 1`). 150 of those 487 already ended short at 362edcb, through the rounded hand-off path. So the ≤ 1-atom overshoot is pre-existing ADL rounding in mode 4, and 5803a0d only adds cases. The bound by hand: the rest's cap after closing `c` from cap `C` is ≥ `C − c − 1`, so a 0 cap means `qty − c ≤ C − c ≤ 1`. The seller pays the open fee and IM on 1 atom. **A note, not an issue.** |
| Stale doc | The `legCloseCap` docstring (`K:243-245`, "no 1-raw dust leg with floor-cap 0 … can ever be left behind") is **true again for Trade remainders**: mode 1 sweeps, mode 0 (`K:1018`) and mode 2/3 (`K:1119`) gate. ADL can still create such legs, but the docstring is about Trade. Item 4 of the #236 reopen ask is moot. |

### 1e. Does it fix the #237 scenarios?

The setup is the #237 witness: the AMM is short raw 3 on short oi 4 / raw 6, and taker A holds long 1.

1. **A's full close (Op 11 mode 1 or Op 23 mode 1/4)** succeeds. The AMM's rest (raw 1, cap ⌊1·3/4⌋ = 0) is swept in
   the same instruction, leaving short oi 3 / raw 3 with the AMM FLAT.
   - Upstream's `witness_236_adl_full_close` proves this post-state at the kernel step.
   - t97 asserts it under Op 11.
2. **B closes a long against the AMM:**
   - **mode 1** no longer hits 103 on the AMM's cap 0, because the AMM has no short leg left. Mode 1 itself now needs
     an AMM short, so it is the wrong mode here.
   - **mode 4** gets `cBoth = 0`, then a mode-2 hand-off into the AMM's FLAT slot, which passes `K:1108`. **Fixed.**
3. **B opens a short against the AMM (mode 0):** the AMM becomes long from FLAT and passes `K:989`. **Fixed.** t97
   asserts the mode-0 open and then a mode-4 flip.
4. **Inside a single mode-4 instruction:** suppose A flips (sells more than A's long, the AMM buying):
   - the `cBoth` step sweeps the AMM's 0-cap rest;
   - then `rem1 > 0` finds both legs flat;
   - so it goes straight to mode 0.

   Before 5803a0d this failed 121 inside the same instruction. **Fixed.**

**Test coverage:** t97 drives Op 11 only.
- It asserts the swept close (mode 1), then a mode-0 open and a mode-4 flip on the **already-swept, fresh** slots.
- Item 4 (sweep, then continue inside one mode-4 instruction) is **by source plus our mode-4 port only** (§1d); t97 does not exercise it.
- Op 23, the mirrored direction (AMM long dust) and the hand-off are covered by source only. They are the same kernel, and the code is symmetric.

**Not fixed: dust created by ADL (#192).** A liquidation / ADL that lowers `oi` shrinks every leg's cap. A small AMM leg
can reach cap 0 on a live side.
- Then opposite fills fail exactly as in #237 until Op 13 runs.
- A 0-cap leg can never be a mode-1 counterparty (`sideCapAndRedU64` requires `qty ≤ cap`), so no later trade sweeps it.

This was outside #237's text, which was about the trader-triggered path, and it predates #236.

## 2. Proofs (Q2)

### 2a. The new theorems (KF §11)

| Theorem | Statement | Level |
|---|---|---|
| `legCloseCap_fwd` (`KF:908`) | `legCloseCap` never fails and returns `legCloseCapVal`, within 8 stack bytes | general helper |
| `sweep_preserves_oi_le_raw` (`KF:924`) | If `red ≤ rLeg ≤ rMkt`, `rem > 0` and `legCloseCapVal rem oi' (rMkt − red) = 0`, then `oi' ≤ rMkt − rLeg` | pure arithmetic, general |
| `sweepStep_fwd` (`KF:976`) | Evaluates one side's remainder step to `K (sweepRed …)`, given at least one side full | kernel fragment |
| `sweepRed_inv` (`KF:1020`) | From `oi' ≤ rMkt − red`, derives `oi' ≤ rMkt − sweepRed …` | arithmetic |
| `bilateralReduceCore_full_close_fwd` (`KF:1037`) | ∃ t, `bilateralReduceCore … true = ok` with the typed post-state at `redL' / redS' = sweepRed …` | **compiled kernel, one call** |
| `bilateralReduceCore_full_close_sweeps_zero_cap` (`KF:1127`) | If long closes in full (`LL.raw = redL`), short keeps `redS < LS.raw`, and `hCap0`: then ok, `oiShort' = oiShort − qty`, `rawShort' = rawShort − LS.raw`, both legs raw 0 / FLAT, and the short leg's `lockedMm = 0` | compiled kernel, **one direction only** |
| `witness_236_adl_full_close` (`KF:1174`) | The (4,4,1) vs (4,6,3) instance at qty 1: the post-state has short oi 3 / raw 3, the LP leg is raw 0 / FLAT / lock 0, and the taker's leg is raw 0 | kernel, literals |

**Premises of `bilateralReduceCore_full_close_fwd`:**

| Premise | What it is | Class |
|---|---|---|
| `q : QFrame`, `hiL/hiS < 8`, `u : Duo … s`, `room : StackRoom s 112` | Typed reads of the dex, the market, both portfolios and both legs at **kernel entry** | mid-run frame (after settle + both `sideCapAndRedU64` inside `tradeCore`) |
| `hOi`, `hL`, `hS` (`0 < red ≤ leg.raw ≤ mkt.raw`) | Restate the `K:910` / `K:916` requires, including the new `rMkt ≥ rLeg` | restated requires (pre-state Inv facts) |
| **`hInv : oi − qty ≤ raw − red`** (both sides) | **The `K:921` require** | **assumed success guard. Unchanged since ea503af** |
| `full : LL.raw = redL ∨ LS.raw = redS` | One leg flattens, stated on free `red`, not on `qty = legCloseCap(taker)` | free input relation |
| `act`, `fitL / fitS` (`SyncFits` at the swept reds) | The `activeLegs` count and the no-wrap side conditions of the re-sync | pre-state arithmetic |

**What is genuinely new and derived:**
- the sweep branch is evaluated, not assumed;
- the second require (`K:950`) is discharged from `hInv` + `rLeg ≤ rMkt` (`sweepRed_inv`);
- the typed post-state now carries the swept reds;
- the corollary concludes the swept leg is raw 0 / FLAT / `lockedMm = 0`, with the market raw down by the whole leg.

### 2b. What is still missing

1. **`hInv` is still assumed. The ea503af ask (our #236 reopen item 1) is not met.**
   - `redL` / `redS` are still free.
   - No ADL-side forward spec of `sideCapAndRedU64` exists. `git grep sideCapAndRed` over Verify finds only:
     - `sideCapAndRed_fwd` at `oi = raw` (`KF:557`);
     - the backward `sideCapAndRedU64_spec` (`AbstractCensorshipBounds.lean:235`);
     - the footprint.
   - `sweep_preserves_oi_le_raw` is the right *kind* of lemma, but for the sweep. The rounding facts behind
     `K:921` (`⌈q(raw−oi)/oi⌉ ≤ raw−oi` and `⌈r(raw−oi)/raw⌉ ≤ raw−oi`) are still not stated.
2. **Premise shape (item 2).** The theorem is still stated on free `red` with `full`, not on
   `qty = legCloseCap(taker) ≤ legCloseCap(counterparty)`. The corollary takes `hCap0` as a premise, not as a
   consequence of the trade.
3. **Level (item 3).** Nothing lifts the kernel step to `tradeCore`, `Core.dispatch`, Op 11 / Op 23, or the ELF.
   - `TF` is unchanged, and `ReduceHyps.unred` (`oi = raw`) still gates `tradeCore_close_fwd` /
     `core_dispatch_bilateral_reduce_close_exists`.
   - INVARIANTS #14 still says so: "No compiled matcher reducing fill or whole-dispatch ADL-reduced trade has an
     execution theorem".
4. **#237's proof ask** was "prove that the AMM accepts an opposite fill after the close". **It is not met.**
   - The corollary stops at the kernel post-state: FLAT / raw 0 / lock 0.
   - Nothing proves `freeLegIfEmpty`, the following mode-0 or mode-2 step, or the in-instruction mode-4 continuation.
   - Only t97 shows them.
5. **The corollary covers one direction.** Long full / short swept is stated. The mirror follows from the general
   `_fwd` + `sweepRed`, but is not stated.
   - INVARIANTS #14's "auto-clearing of **any** 0-cap counterparty residual" holds at the kernel step, given `hInv`.

**Soundness:**
- The added lines contain no `sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` / `extern` / `unsafe`.
- `sweepRed_le` (`KF:1014`) is unused (6 lines of slop).
- Existing users of `bilateralReduceCore` outside KF were not edited:
  - `bilateralReduceCore_foot` (`PromiseCoreKernelFootprints.lean:273`);
  - `bilat_rule` (`PromiseCoreWaveHandlersTradeCore.lean:459`).

  Both are footprint / `TA` frame rules proved by tactics (`foot_run`, `svm_symexec`). Neither pins the debit amount or
  says the leg stays open, so they plausibly re-check unchanged. This holds only if upstream's build is green; we did
  not compile it.

## 3. ELF and ABI (Q3)

| Core `percolator.so` | Size | sha256 |
|---|---|---|
| r16 deployed (85709e4) | 113,664 B | `a79323f1…7e26` |
| 1f5b322 … 362edcb | 113,584 B | `4011e5fd7354edacd207db3066d69fb5d5b793fbf87883bdebed25e9b15306a4` |
| **5803a0d** | **113,920 B (+336)** | **`642e7ef273b8affe89242caf1aea61f7cf2b9dc5dd31dc156f96e3186b3cccdd`** |

- **Pins and local build:**
  - The new values are upstream's pins (`TypedCertifiedCore.lean:20-21`, `TypedCertifiedIndex.lean`).
  - **The hash matches an existing local build of 5803a0d** (`/home/ubuntu/build-tree/bc2a0c6/src`, HEAD 5803a0d,
    clean, `build/percolator.so` dated 04:33Z). This review did not build it.
  - The other 11 pins are unchanged (the `TypedCertifiedIndex` diff touches only the `.core` lines).
- **objdump diff, old `4011e5fd` (local copy in an antt-elf worktree) vs new; branch and call offsets normalised:**
  - 13,733 → 13,775 instructions (+42 × 8 B = +336 B, exactly the size delta);
  - every change sits in **one contiguous region** (old insns 3683-3878 → new 3683-3920);
  - everything else is identical up to offsets.

  This fits a single inlined `bilateralReduceCore` (one call site, inside `@[noinline] tradeCore`).
- **Behaviour diff vs 362edcb:** only §1a.
  - One-leg-flat mode-1 reduces whose survivor is 0-cap now end with the survivor swept, instead of left as 0-cap dust.
  - The success set is unchanged (port).
  - The new 103 conjunct is unreachable under the invariant.
- **ABI is unchanged:**
  - no instruction encoding, account list, layout or error-code change;
  - no new accounts are needed: the swept leg is in the portfolio already passed.
- **vs r16:** r16 has neither #236 nor #237. A trader stuck there waits for other flow (REVIEW-1f5b322 §3).

## 4. Ledger (Q4)

**Before review:** `LEAN_REPO=/home/ubuntu/build-tree/read-bec5e1c scripts/proof-ledger-check.sh origin/main` gives
20 same, 6 changed, 19 missing-unreviewed, 186 ok, 529 WEAKER.
- These are the **same 25 rows that moved at 1f5b322**.
- For every row and every pinned replacement: statement text identical, section ctx identical.
- `explain_tdeps` 362edcb → 5803a0d: the **only** changed reachable defs are `bilateralReduceCore`
  (`629ed6d5d719 → f2b25ad7cb06`), plus `expectedElfSize` / `expectedSha256Hex` for the three `TypedCertifiedCore` ELF
  rows.

| Rows | Count | Verdict | Note |
|---|---|---|---|
| `TypedCertifiedCore.certified_core_{chain_step_preserves_globalInv, refines_dispatch_ok, refines_dispatch_err}` | 3 | STRONGER, kept | ELF re-pin |
| `TypedCertifiedCore.entry_ok_iff`, `TypedEntrypointDispatch.{entry_ok_iff, core_entrypoint_protocol}`, `TypedChainComposition.typed_of_exec`, `TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws`, op13 / op14 / op16 / op17 / op19 ×2 constructive | 11 | kept | not about Trade mode 1 |
| 10 insurance/buffer exit rows (pinned to `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger`) | 10 | WEAKER, kept | reached through the nested Core dispatch |
| `TypedTradeAndLiqSpecs.tradeCore_openImChecks` | 1 | EQUIVALENT, kept | premise `mode = 0`, never reaches the kernel |

**Why the reason text is new.** Unlike 1f5b322, this change **alters success post-states** (4,096 in our port). The
reason text therefore does not reuse 1f5b322's "only removes a failure". These rows keep their verdicts because:
- their statements are unchanged;
- they quantify over `Core.dispatch` / the pinned ELF, whatever the kernel does;
- they re-check as long as upstream's build is green (not compiled by us).

**Rows that did not move:**
- **S04 forward-close rows** (`tradeDispatch_spec`, `tradeNettedCore_reducing_{offMark,multi}_exists`,
  `trader_reducing_close_forward_core_and_matcher`, `oracleAmm_and_tradeNettedCore_reducing_offMark_exists`,
  `handleTrade_bothIm`) **stay WEAKER**. They were whole-dispatch forward theorems, and 5803a0d adds only a kernel step
  with an assumed `K:921` guard (§2b).
- **Generator side effect:** as at 1f5b322, 4 MISSING/WEAKER rows had only their informational `reviewed_fp`
  refreshed. They are `TypedToken2022Chain.token2022_{step,trace}_preserves_globalInv`,
  `TypedMultiMarketOutageExit.op10_refreshLeg_constructive` and `TypedMode4BothImOp11.handleTrade_bothIm`. Their
  verdicts and reasons are unchanged.

**After:** 20 same, 0 changed, 0 missing-unreviewed, 201 ok, 539 WEAKER. The checker exits rc=1 only because WEAKER
> 0, which is unchanged since ca1d7ab.

`replacements.tsv` vs 362edcb:
- 25 rows have a refreshed pin and reason;
- 4 rows have only `reviewed_fp` refreshed;
- no row was added or removed;
- no verdict changed.

## 5. LOC and slop

| | 362edcb | 5803a0d | Change |
|---|---|---|---|
| Verify | 43,502 | **43,738** | **+236** (KF 981 → 1,217: +301 / −65; the two pin files ±0) |
| Implementation | 13,160 | 13,186 | +26 |

- Verify is 3,738 over the 40K soft cap.
- **Mostly not slop.** The sweep lemmas and the corollary are what the new branch needs.
  - `legCloseCap_fwd` is a reusable general lemma.
  - Exception: `sweepRed_le` (`KF:1014`, 6 lines) is unused.
- The restated `bilateralReduceCore_full_close_fwd` repeats `sweepRed (…) LL.rawBasis redL (M.oiLong − qty)
  M.rawBasisLong` eight times in its premises and conclusion. A local `let` or abbreviation would cut about 15 lines.
  Cosmetic.
- **Docs:**
  - INVARIANTS #14 / PROOFS §4.6 describe the kernel-level sweep accurately.
  - They do not say that `hInv` is assumed: the same wording gap as REVIEW-ea503af §1c.

## 6. Findings, #237 closure, ops (Q5)

**Is closing #237 justified?** **Yes for the program.**
- The trader-created 0-cap AMM leg can no longer exist after any mode-1 / mode-4 / Op 23 close.
- The accounting is exactly what Op 13 would do.
- There is no money effect.

**The proof clause is unmet** (§2b item 4). Like #236's, that is a comment on the issue, not a new issue.

### 6A. Suggested comment on #237 (for the user to post, if they choose)

> 5803a0d fixes the trigger. `bilateralReduceCore` (`Kernels.lean:924-947`) now sweeps the leg that survives a full
> close when its `legCloseCap` is 0. The market accounting is Op 13's ACTIVE path: oi kept, raw minus the whole leg. The
> leg goes FLAT, `activeLegs −1`, and its lock is released.
> - Our port of the old vs new kernel (all `oi ≤ raw < 12`, every leg and qty): the success set is identical. There are
>   4,096 changed post-states, all cap-0 sweeps, and every one equals "old reduce + Op 13". No mode-1 post-state keeps a
>   0-cap remainder.
> - In 5803a0d's ELF, the only code change is one contiguous region (+336 B).
> - t97 shows the mode-0 open and the mode-4 flip after the close, under Op 11.
>
> Still open:
> 1. **The proof half of this issue** ("prove that the AMM accepts an opposite fill after the close").
>    `bilateralReduceCore_full_close_sweeps_zero_cap` (`PromiseCoreKernelFwd.lean:1127`) stops at the kernel
>    post-state: FLAT, raw 0, lock 0. It is not lifted to `tradeCore` / dispatch. Nothing proves `freeLegIfEmpty`, the
>    following mode-0 or mode-2 step, or the mode-4 continuation in the same instruction. It also keeps `hInv` as a
>    premise (see #236).
> 2. **Only the long-full / short-swept direction is stated** as a corollary.
> 3. **Out of scope here but the same symptom:** a 0-cap leg left by ADL itself (#192) on a live side still blocks
>    opposite fills against the AMM (103 / 121) until someone sends Op 13. A 0-cap leg can never be a mode-1
>    counterparty, so no later trade sweeps it. Either document that LPs / keepers must crank Op 13 for cap-0 legs, or
>    have `tradeNettedCore` sweep a 0-cap opposite leg before the hand-off / open.
>
> (Review: percolator-cli proof-ledger/REVIEW-5803a0d.md.)

### 6B. Suggested comment on #236 (for the user to post, if they choose)

> 5803a0d restates `bilateralReduceCore_full_close_fwd` (`PromiseCoreKernelFwd.lean:1037`) with the #237 sweep. It
> derives the new second require (`Kernels.lean:950`) via `sweep_preserves_oi_le_raw`. **Items 1–3 of the ea503af
> comment still stand:**
> 1. `hInv : oi − qty ≤ raw − red` (the `Kernels.lean:921` require) is still a premise, with `redL` / `redS` free.
>    There is still no ADL-side forward spec of `sideCapAndRedU64`.
> 2. The theorem is still stated on `full` (free reds), not on `qty = legCloseCap(taker) ≤ legCloseCap(counterparty)`.
> 3. It is not lifted to `tradeCore` / dispatch. `ReduceHyps.unred` (`PromiseCoreTradeFwd.lean:245`) is unchanged, so
>    the S04 forward-close rows of #200 stay WEAKER.
>
> Item 4 (the `legCloseCap` docstring) is moot now: mode 1 can no longer leave a 0-cap remainder, so "no … dust leg
> … can ever be left behind" is again true for Trade.

### 6C. New distinct findings

**None.** Notes considered and not filed:
- The partial-reduce 103 (§1d) is pre-existing, never blocks a full exit, and is intended.
- ADL-created 0-cap dust (#192) is pre-existing; it is mentioned in the #237 comment, item 3.

**Ops (ours):**
- **Rounds built from 5803a0d or later:** a trader's close can no longer put the AMM into the blocked state.
- **The keeper change is still needed**, at lower priority. `isDeadLeg` (`src/lean/liquidator.ts:697`) matches only
  `oi == 0`, so it does not crank Op 13 for a **cap-0 leg on a live side**. ADL / liquidation (#192) can still create
  such a leg, including on the AMM/vault portfolio, and then opposite fills against the AMM fail 103/121 until someone
  sends Op 13.
  - **The fix:** add the `legCloseCapExact(raw, oi, rawSide) == 0` case (ACTIVE gate, `K:500`), which
    `planDeadLegs`'s simulator (`liquidator.ts:578`) already models. Prioritise the vault/LP portfolio.
- **No client simulator of a mode-1 / mode-4 reduce was found.**
  - Checked by name: `sideCapAndRed` appears nowhere in `src/`.
  - The users of `legCloseCapExact` / `effOfRaw` in `src/`, `scripts/` and `tests/` are the Op 12 / Op 13 / takeover simulators in `liquidator.ts` (`:341`, `:578`, `:1112`) and devnet scripts that compute the closer's **own** cap.
  - None of them predicts the counterparty's remainder after a close. Not checked: whether any devnet script later reads the counterparty leg and expects 0-cap dust.
- **r16 (keys burned)** has neither fix.

## 7. Verdict

1. **#237 fixed in the program? Yes, for the trigger it reported** (Op 11 mode 1 / mode 4 / Op 23; one kernel).
   - The sweep fires only when the other leg goes flat and the survivor has `rem > 0` with `legCloseCap = 0`.
   - It is Op 13's ACTIVE market accounting (4,096 / 4,096 equal in our port).
   - The value moved is under 1 atom of effective OI, the same transfer permissionless Op 13 already allows.
   - The only new failure path, `rMkt ≥ rLeg`, is off-invariant.
2. **Proof:** compiled kernel step only. `hInv` and free reds are still assumed, so #236 items 1–3 stand. #237's
   "opposite fill accepted" is not proved; only t97 shows it.
3. **ELF:** 113,920 B / `642e7ef2…ccdd`, matching a local build of 5803a0d. One contiguous code change of +336 B. ABI
   unchanged.
4. **Ledger:** 25 rows re-pinned, 0 restored, 0 weakened; 201 ok / 539 WEAKER. Verify +236 → 43,738.
5. **Closing #237 is justified** for the program. Post 6A for the proof gap and the ADL-dust note, and 6B on #236.
   **Keeper:** still extend `isDeadLeg` to live-side cap-0 legs for ADL-created dust, at lower priority.

## Files

- `proof-ledger/REVIEW-5803a0d.md` (this file).
- `proof-ledger/make_replacements.py`: new section `362edcb..5803a0d`. It re-adds the 25 stale rows with the same
  names and verdicts and a new reason (`_PL` / `_SW` / `_EL2`).
- `proof-ledger/replacements.tsv`: regenerated at 5803a0d.
