# Proof-ledger review: 1f5b322 → ea503af (lean-svm 5b2e20c, unchanged)

One upstream commit: **ea503af** "Prove #236 ADL full-close forward liveness and (4,4,1) vs (4,6,3) witness".

- **Files:** `Percolator/Verify/PromiseCoreKernelFwd.lean` +95 / −0, `PROOFS.md` +9 / −3, `INVARIANTS.md` +1 / −1.
  Nothing else: no `Percolator/Core`, no pin file, no `svm-runner`, no `lake-manifest.json`.
- **New in `KF` §11:** `deriveAdlVal`, `deriveAdl_fwd` (`KF:888`), `bilatSideMkt`, `bilatMktGen`,
  `bilateralReduceCore_full_close_fwd` (`KF:906`), `witness_236_adl_full_close` (`KF:947`).
- **Not used anywhere else.** `git grep` finds the new names only in KF, PROOFS and INVARIANTS.
  `PromiseCoreTradeFwd.lean` (`ReduceHyps.unred`, `tradeCore_close_fwd`, `core_dispatch_bilateral_reduce_close_exists`)
  is unchanged.

```
LEDGER 1f5b322:  20 same, 0 changed, 0 missing-unreviewed, 197 replaced-ok, 543 replaced-WEAKER   (REVIEW-1f5b322)
LEDGER ea503af:  20 same, 0 changed, 0 missing-unreviewed, 197 replaced-ok, 543 replaced-WEAKER   (no row moved)
```

Date: 2026-12-19. This review is read-only:
- `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c` (fetched);
- `gh issue view 236` / `237 --comments`;
- the ledger checker.

Nothing was built. No Lean was compiled.

Abbreviations:
- `K` = `Percolator/Core/Kernels.lean`.
- `KF` = `Percolator/Verify/PromiseCoreKernelFwd.lean`.
- `TF` = `Percolator/Verify/PromiseCoreTradeFwd.lean`.

## Result

**The #236 proof half is partly done, at the kernel step only.**

- **The new theorem is general at the kernel.** `bilateralReduceCore_full_close_fwd` has no `oi = raw` premise and no
  `0 < oi` premise, accepts any counterparty leg, and needs no premise that the remainder's `legCloseCap > 0`.
- **The reds are free and `K:918` is assumed.** `redL` / `redS` are **free inputs**. The `K:918` require
  `oi' ≤ raw'` is **assumed** as premise `hInv`. Only one numeric witness links them to what `tradeCore` actually
  passes in (`sideCapAndRedU64` at `qty = legCloseCap(taker)`).
- **Level:** "Compiled kernel": one `bilateralReduceCore` call from a typed state at kernel entry. It is **not** at
  `tradeCore`, `Core.dispatch` or ELF level. No Op 11 / Op 23 transaction is shown to succeed on an ADL-reduced side.
- **0-cap remainder:** the counterparty's 0-cap remainder is concluded only for the witness literal
  (`legCloseCap 1 3 4 = 0`), not in general.
- **Docstring:** the `legCloseCap` docstring (`K:243-245`) is **not** fixed.
- **Elsewhere:** no program change. Ledger: 0 rows moved, and the S04 forward-close rows stay WEAKER. #237 is not
  touched.

## 1. The new theorems (Q1)

### 1a. `bilateralReduceCore_full_close_fwd` (`KF:906`)

The conclusion is
`∃ t, bilateralReduceCore m pL pS iL iS qty redL redS cur true s = .ok () t ∧ StackStep s t 96 ∧ Duo … t …`. The
typed post-state is `bilatMktGen M LL LS qty redL redS`, with both legs re-synced (`refHdr` / `refLeg`).

| Premise | What it is | Class |
|---|---|---|
| `q : QFrame`, `hiL/hiS < 8`, `u : Duo … s0 s D M HL LL HS LS`, `room : StackRoom s 96` | Typed reads of the dex, the market, both portfolios and both legs at **kernel entry** `s` | Frame at a mid-run state: after settle and both `sideCapAndRedU64` calls inside `tradeCore` (`K:1033-1043`) |
| `hOi : qty ≤ oiLong ∧ qty ≤ oiShort` | The `K:907` require | Restated require |
| `hL / hS : 0 < red ≤ leg.raw ≤ mkt.raw` | The `K:907` and `K:913` requires | Restated require |
| `hInv : oi − qty ≤ raw − red` (both sides) | **The `K:918` require** | **Assumed success guard.** This is exactly the rounding fact #236 needs (`⌈q(raw−oi)/oi⌉ ≤ raw−oi`, `⌈r(raw−oi)/raw⌉ ≤ raw−oi`), and it is not derived |
| `full : LL.raw = redL ∨ LS.raw = redS` | One leg flattens. Stated on `red`, not on `qty = legCloseCap` | Free input relation |
| `act` | The `activeLegs` count covers the flattened legs | Pre-state arithmetic |
| `fitL / fitS : SyncFits …` | No-wrap side conditions of the post re-sync | Pre-state arithmetic (same shape as the old theorem) |

**Soundness:**
- The added lines contain no `sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` / `extern` / `unsafe`.
- **Satisfiability:** the witness shows the arithmetic premises are jointly satisfiable. This commit does not exhibit a
  state inhabiting `Duo` / `QFrame` / `SyncFits`; the same holds for the old `bilateralReduceCore_fwd`.

**What it adds over the source:**
- With one side flattening, the remainder check is skipped.
- `deriveAdlU64` never fails on any `(oi, raw)`. `deriveAdl_fwd` proves this, and it is genuinely new and general.
- Both `debitLegRaw` calls succeed.
- Every other success condition is a premise that restates the kernel's own `require`s on free `redL` / `redS`.

**What is missing for the general #236 statement:**
1. **An ADL-side forward spec of `sideCapAndRedU64`:** snap `red = rLeg` at `qty = cap`, and `red = ⌈qty·raw/oi⌉`
   otherwise.
   - The only general forward lemma is still `sideCapAndRed_fwd` (`KF:557`). It covers `oi = raw` only
     (`sideCapAndRedU64 oi oi …`).
   - `sideCapAndRedU64_spec` (`AbstractCensorshipBounds.lean:235`) is backward (it assumes `= .ok red`).
   - Its `qty·raw ≤ red·oi` bounds `red` from **below**. That is the ADL-ratio direction, which
     `postAdl_close_preserves_adl_min` (`:260`) uses.
   - `hInv` needs the opposite, **upper** bound (`red − qty ≤ raw − oi`). No lemma states it.
   - The full `git grep sideCapAndRed` over `Percolator/Verify` at ea503af finds nothing else.
2. `hInv` derived from (1).
3. `qty = legCloseCap(taker) ≤ legCloseCap(counterparty)` as the premise, so that `full` follows.
4. A general conclusion that the counterparty remainder may be 0-cap and stays counted.

### 1b. `witness_236_adl_full_close` (`KF:947`)

**Setup:**
- Long side oi 4 / raw 4, with the taker's leg at raw 1.
- Short side oi 4 / raw 6, with the LP's leg at raw 3.
- `qty = 1`.

**It proves:**
- `sideCapAndRedU64 4 4 1 1 = ok 1` (the snap);
- `sideCapAndRedU64 4 6 3 1 = ok 2` (the ceiling);
- `legCloseCap 1 3 4 = ok 0`;
- `bilateralReduceCore … 1 1 2 … true` succeeds.

**Limits:**
- It is a ∀ over any `Duo` state with these numbers plus `SyncFits`. No `SvmState` is constructed.
- It drops the typed post-state (`.imp fun _ h => ⟨h.1, h.2.1⟩`).
- So `legCloseCap 1 3 4 = 0` is computed on literals, not read from the LP's post-trade leg. It matches the
  post-state (LP raw 3−2 = 1, short oi 3 / raw 4) only by arithmetic.

**Relation to the issues:**
- It is the same smallest case as #236 and upstream t97.
- It is also #237's precondition: the AMM/LP is left with a 0-cap leg.

### 1c. Level and reach

- **Tier: Compiled kernel** (the repo's own legend). `bilateralReduceCore` is the compiled Lean kernel.
- **Nothing composes it upward** into:
  - `tradeCore` (`K:1033-1047`: settle, `sideCapAndRedU64` ×2, the kernel, `applyExecSpread`, IM);
  - `Core.dispatch` for Op 11 mode 1/4 or Op 23;
  - the ELF.
- **Upstream's own text concedes this:**
  - INVARIANTS #14: "No compiled matcher reducing fill or whole-dispatch ADL-reduced trade has an execution theorem".
  - PROOFS §4.6: "**Not proved:** whole-dispatch ADL-reduced trades".
- **Wording gap:** INVARIANTS #14 says the theorem "proves forward liveness of full-close bilateral reduces on
  ADL-reduced sides". That is true of the kernel step **given** `hInv` and free reds. The text does not say that
  `hInv` is assumed.

### 1d. Docstring

The docstring is unchanged at ea503af (`K:243-245`): "so no 1-raw dust leg with floor-cap `0` (unclosable through
`Trade`) can ever be left behind". It has been false since 1f5b322, and ea503af's own witness exhibits such a leg.

## 2. Program / ELF (Q2)

- No `Percolator/Core` change, and no `TypedCertifiedCore` / `TypedCertifiedIndex` change.
- The Core pin stays 113,584 B / `4011e5fd7354edacd207db3066d69fb5d5b793fbf87883bdebed25e9b15306a4`
  (REVIEW-1f5b322 §3).
- The other 11 pins are unchanged.
- lean-svm stays at 5b2e20c.
- The ABI is unchanged.

## 3. Ledger and LOC (Q3)

**Checker:** `LEAN_REPO=/home/ubuntu/build-tree/read-bec5e1c scripts/proof-ledger-check.sh origin/main`, with
origin/main = ea503af, gives **20 same, 0 changed, 0 missing-unreviewed, 197 ok, 543 WEAKER**. This is identical to
1f5b322.

**The S04 forward-close rows stay WEAKER:**
- The rows: `tradeDispatch_spec`, `tradeNettedCore_reducing_{offMark,multi}_exists`,
  `trader_reducing_close_forward_core_and_matcher`, `oracleAmm_and_tradeNettedCore_reducing_offMark_exists` and
  `handleTrade_bothIm`.
- They were forward theorems at whole-dispatch / trade level. A kernel step with free reds and an assumed `K:918` guard
  does not restore them.
- The S04 reason ("LOST: all compiled forward reduce/close existence …") is still accurate at compiled-dispatch level,
  so it was not reworded.

**Verdict-moved rows: none.** `replacements.tsv` and `make_replacements.py` were not regenerated, because no pin or
fingerprint moved.

**LOC** (Verify = all `.lean` files under `Percolator/Verify`):
- Verify goes 43,191 → **43,286 (+95)**, all in `PromiseCoreKernelFwd`. That is 3,286 over the 40K soft cap.
- Implementation is unchanged (13,143).
- Not slop: `deriveAdl_fwd` is a reusable general kernel lemma, and the witness (~45 lines) is the issue's example.
- PROOFS' module table jumps 875 → 981 because the old 875 was stale (the file had 886 lines).

## 4. #237 and new findings (Q4)

- **#237 (open) is not touched.**
  - There is no Core change.
  - No theorem covers an opposite fill against a 0-cap AMM leg, Op 13 after the close, or a same-instruction clear.
  - The witness formalises only #237's precondition.
- **No new distinct finding.** The gaps in §1a are the unmet parts of #236's own proof ask. They belong in the #236
  comment (§5), not in a new issue.

## 5. Suggested comment on #236 (for the user to post, if they choose)

> ea503af adds `bilateralReduceCore_full_close_fwd` (`PromiseCoreKernelFwd.lean:906`), `deriveAdl_fwd` (`:888`) and
> `witness_236_adl_full_close` (`:947`). Together they cover:
> - the kernel step for any `(oi, raw)`, with no remainder-cap premise;
> - the (4,4,1) vs (4,6,3) case, concretely.
>
> Still open from the reopen ask:
> 1. **`hInv` is assumed.** `redL` / `redS` are free inputs, and `hInv : oi − qty ≤ raw − red` is the
>    `Kernels.lean:918` require taken as a premise. The #236 rounding fact is exactly that this holds for what
>    `tradeCore` passes in.
>    - Please add an ADL-side forward spec of `sideCapAndRedU64`: snap `red = rLeg` at `qty = cap`, and
>      `red = ⌈qty·raw/oi⌉` otherwise. Today only `sideCapAndRed_fwd` at `oi = raw` exists. The backward
>      `sideCapAndRedU64_spec` gives only the lower bound `qty·raw ≤ red·oi`, not the upper bound `hInv` needs.
>    - Derive `hInv` from it via `⌈q(raw−oi)/oi⌉ ≤ raw−oi` and `⌈r(raw−oi)/raw⌉ ≤ raw−oi`.
> 2. **The premise and the conclusion.** State the theorem with `qty = legCloseCap(taker) ≤ legCloseCap(counterparty)`,
>    so that `full` follows. Conclude in general that the counterparty's remainder may be 0-cap. Today the witness
>    only computes `legCloseCap 1 3 4 = 0` on literals and drops the post-state.
> 3. **Lift to dispatch.** Lift it through `tradeCore_close_fwd` / `core_dispatch_bilateral_reduce_close_exists`,
>    dropping `ReduceHyps.unred` (`PromiseCoreTradeFwd.lean:245`). Then a full Op 11 mode-1 (and Op 23) close on an
>    ADL-reduced side is a forward theorem at dispatch level. Until then the S04 forward-close rows of #200 stay WEAKER
>    (the ledger is unchanged: 197 ok / 543 WEAKER).
> 4. **The `legCloseCap` docstring** (`Kernels.lean:243-245`, "no 1-raw dust leg … can ever be left behind") is still
>    unchanged, and the new witness contradicts it.
>
> (Review: percolator-cli proof-ledger/REVIEW-ea503af.md.)

## 6. Verdict

1. **Is the #236 proof half done? Partly, at the kernel step only.**
   - Done: the theorem is general in `(oi, raw)` and in the counterparty, with no remainder-cap premise.
   - Not done:
     - the reds are free and the `K:918` guard is assumed;
     - it is not lifted to `tradeCore`, dispatch or ELF;
     - the 0-cap remainder is shown only in the literal witness;
     - the docstring is not fixed.
2. **Program:** unchanged. The Core pin `4011e5fd…06a4` is unchanged.
3. **Ledger:** unchanged (0 restored, 0 weakened, 543 WEAKER). Verify +95 LOC (43,286).
4. **#237:** not touched. No new issue.

## Files

- `proof-ledger/REVIEW-ea503af.md` (this file). No ledger data file changed.
