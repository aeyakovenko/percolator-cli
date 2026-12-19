# Proof-ledger review: e0db2ac → 1f5b322 (lean-svm 5b2e20c, unchanged)

This review covers one upstream commit (nothing else landed after e0db2ac):

- **1f5b322** "Fix #236 ADL counterparty-dust full-close liveness, recertify Core, and add LiteSVM test".
  - **Program:** `Percolator/Core/Kernels.lean` +1 / −2, inside `bilateralReduceCore` only.
    `git diff e0db2ac 1f5b322 -- Percolator ':!Percolator/Verify'` touches nothing else.
  - **Proofs:**
    - `PromiseCoreKernelFwd.lean` +26 / −15: `remCap` is split into `remCap_step` + `remCapBoth`, and
      `bilateralReduceCore_fwd` is re-proved with the same statement.
    - The Core pin is changed in `TypedCertifiedCore.lean:21` and `TypedCertifiedIndex.lean:82`.
  - **Docs:** PROOFS / INVARIANTS / README change anchors only (+12 / −12).
  - **Test:** `svm-runner/src/boring_tests.rs` +104 adds `test_97_issue236_adl_counterparty_dust_full_close`.
  - `lake-manifest.json` is unchanged, so lean-svm stays at **5b2e20c**.

```
LEDGER e0db2ac:  21 same, 0 changed, 0 missing-unreviewed, 196 replaced-ok, 543 replaced-WEAKER   (REVIEW-e0db2ac)
LEDGER 1f5b322:  20 same, 6 changed, 19 missing-unreviewed, 182 replaced-ok, 533 replaced-WEAKER   (before this review)
LEDGER 1f5b322:  20 same, 0 changed, 0 missing-unreviewed, 197 replaced-ok, 543 replaced-WEAKER   (after; 0 restored, 0 weakened)
```

Date: 2026-12-19. This review is read-only:
- `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c` (fetched; HEAD there is af61e48,
  so every source citation below is `git show origin/main:`);
- `gh issue view 236 --comments`;
- the ledger indexer;
- a Python port of the mode-1 kernel arithmetic (§1c).

Nothing was built. No Lean was compiled. The LiteSVM test was **not** run by us.

Abbreviations:
- `K` = `Percolator/Core/Kernels.lean` at 1f5b322.
- `T` = `Percolator/Core/TradeAndLiqOps.lean`.
- `KF` = `Percolator/Verify/PromiseCoreKernelFwd.lean`.
- `TF` = `Percolator/Verify/PromiseCoreTradeFwd.lean`.

## Result

**#236: fixed by source for the full close, in every Trade path (Op 11 mode 1, mode 4, and Op 23 through the same
`tradeCore`). There is no Lean forward-existence theorem for it. The evidence is the upstream LiteSVM test plus our
kernel port.**

- The smallest stuck state now succeeds:
  - the taker's leg goes flat;
  - the LP keeps 1 raw with close cap 0;
  - the market goes to long 3 / 3, short 3 / 4.
- **No accounting risk.** The change only removes a 103 failure. No write moved. `OI ≤ raw`, the raw sums and
  `activeLegs` all come from code that did not change.
- **What is new:** a mode-1 close that flattens one leg may leave the *other* leg with a 0-cap remainder.
  - It is still counted and still margined.
  - Anyone can clear it with Op 13 (`ClearDeadLeg`, permissionless).
  - For the AMM/vault this is an ops item, not a money gap (§1d).
- **The S04 rows stay WEAKER.** `bilateralReduceCore_fwd` / `ReduceHyps.unred` still require `oi = raw`, so they
  exclude exactly the ADL case.

## 1. Program change (Q1)

### 1a. The diff (`K:920-926`)

```diff
   if requirePosRemEff then
     let rLegL' := rLegL - redL
     let rLegS' := rLegS - redS
-    if rLegL' > 0 then
+    if rLegL' > 0 && rLegS' > 0 then
       SolanaM.require ((← legCloseCap rLegL' oiL' rMktL') > 0) PErr.invalidParams
-    if rLegS' > 0 then
       SolanaM.require ((← legCloseCap rLegS' oiS' rMktS') > 0) PErr.invalidParams
```

Old and new behaviour of the remainder check:

| Leftover raw on each side | Old | New |
|---|---|---|
| Both legs keep raw | Each leg's floor cap must be > 0 | Unchanged |
| Either leg goes flat | The other leg's floor cap must be > 0 | **No remainder check** |

**Unchanged:**
- the rounding: `proportionalRawRedU64` is a ceiling (`K:515`), `legCloseCap` is a floor (`K:246`), and the full-close
  snap is in `sideCapAndRedU64` (`K:889`);
- every other `require`, including `oiL' ≤ rMktL' ∧ oiS' ≤ rMktS'` (`K:918`);
- all writes.

**Callers:**
- `bilateralReduceCore` has one call site, `tradeCore` mode 1 (`K:1047`, `requirePosRemEff = true`).
- Mode 4 (`tradeNettedCore`, `K:1151`) reaches it as the `cBoth = min(qty, closeB, closeS)` step.
- Op 23 (`handleTradeWithMatcher`, `T:630-633`) reaches it through the same `tradeCore` / `tradeNettedCore`. It has no
  separate gate on the counterparty's remainder.

### 1b. The smallest case (the issue's comment)

Starting state:
- long side: oi 4 / raw 4. The taker is long with raw 1, so its cap is 1.
- short side: oi 4 / raw 6. The LP is short with raw 3 (cap ⌊3·4/6⌋ = 2), and another short holds 3.

The trade is a full close, qty 1:
- `redL = 1`, a snap because qty equals the taker's cap.
- `redS = ⌈1·6/4⌉ = 2`.
- Afterwards `rLegL' = 0` and `rLegS' = 1`, so the check is skipped.
- `oiS' = 3 ≤ rawS' = 4` holds.

Result: **ok**.
- The LP keeps raw 1 with `legCloseCap(1, 3, 4) = 0`.
- Upstream t97 asserts exactly this state: long 3 / 3, short 3 / 4, LP leg (2, 1). It then clears the LP's dust with
  Op 13, which leaves short 3 / 3.
- The same t97 also asserts that a *partial* reduce of both legs (other_l 3→2 against s_lp 3→1) is still refused
  with 103.

### 1c. Our kernel port (`sideCapAndRedU64` + `bilateralReduceCore` checks, old and new; no settle, spread or margin)

**Full close at the taker's cap** (taker long, LP short):
- Scope: all `oi ≤ raw < 14` on both sides, and any LP leg with `cap(LP) ≥ cap(taker) > 0`.
- 227,949 states.
- Old: **5,991 refused** with 103.
- New: **0 refused**, and the taker is flat in every one.
- In all 5,991 formerly stuck states, the LP keeps a 0-cap remainder.
- The 5,991 is not the issue's 233: we do not require `oiL = oiS` here.

**Every qty, balanced oi** (`oiL = oiS < 12`):
- 326 old-103 → new-ok transitions. In 163 the long leg goes flat and the short keeps 0-cap dust; in 163 it is the
  reverse.
- There are no other kinds of transition.
- In every post-state, `oi' ≤ raw'` holds. The 0-cap leg passes the Op 13 ACTIVE gate (`oi == 0 || cap == 0`,
  `K:500`), and `oi ≤ raw − rawB` still holds after the clear.

**Why the full close can no longer fail on rounding:**
- For the reduced counterparty, `redS − qty = ⌈qty(raw−oi)/oi⌉ ≤ raw − oi` whenever `qty ≤ oi`.
- For the snapped leg, `rLeg − ⌊rLeg·oi/raw⌋ = ⌈rLeg(raw−oi)/raw⌉ ≤ raw − oi`.
- So `K:918` always holds for these two moves.

### 1d. New-risk checklist

| Question | Answer |
|---|---|
| Does the taker's full close succeed in the stuck states? | **Yes, by source and by our port.** Both conditions are needed: qty = the taker's cap, and that cap ≤ the counterparty's cap. If the LP's cap is smaller, the taker first closes the LP's cap (the LP leg snaps flat, so the check is skipped). The taker's own remainder is then unchecked, and if it is 0-cap it is cleared by Op 13. |
| OI ≤ raw | Kept: the require at `K:918` is unchanged. |
| Raw sums | Kept: `rMkt −= red` and `leg −= red` are unchanged. |
| `activeLegs` | Kept: `debitLegRaw` (`K:878`) is unchanged, and a 0-cap leg stays active and counted. |
| Uncounted remainder? | **No.** The 0-cap leg stays in `rawBasis` / `activeLegs`. Its margin is `computeMarginWithAdlFloor` (`K:282`) with `effQtyCeil ≥ 1`, so it locks at least the market's margin floor. |
| Unclosable remainder? | **Not through Trade.** Its cap is 0, so `sideCapAndRedU64` refuses any `qty > 0`. **It is closable by Op 13 `ClearDeadLeg`** (`T:382`). That op has no signer check beyond the fee payer. It works on ACTIVE when cap = 0 (`K:500`, oi kept, raw −= rawB) and on WINDDOWN (proportional oi reduction). `ResolveMarket` requires `raw == 0 ∧ activeLegs == 0` (`SimpleOps.lean:307`), so a 0-cap leg cannot survive into RESOLVED; it must be cleared during WINDDOWN. This is the same path as the pre-existing #192 dust (t96). |
| Can a trader dump dust onto the AMM or others? | **Onto a consenting mode-1 counterparty only.** Op 11 needs both owners' signatures, and under Op 23 the LP is the AMM. The trader must also have an ADL-reduced side (`oi < raw`). The AMM/vault leg then: (a) cannot absorb closes from the other side on that leg (cap 0) until it grows or is cleared; (b) keeps `totalIm > 0`, so the vault counts as "open" (`PercolatorVault.lean:785/854`: deposits need trailing market accounts, and withdrawals pass the `totalIm ≤ postEq/5` gate). A last-LP full drain is therefore refused until someone cranks Op 13. Value at stake: less than one atom of effective OI. Op 13 re-spreads it over the other holders on that side (oi kept, raw falls). **Not a money gap.** The same 0-cap state was already reachable through ADL / #192, so only *on-demand* creation is new. **Ops:** the keeper should crank Op 13 on any 0-cap leg of the vault / LP portfolio. |
| Self-dust | With the symmetric skip, a taker's *partial* reduce that exhausts the counterparty can leave the taker with 0-cap dust. The old check blocked this. It is self-inflicted and cleared by Op 13. |
| Still refused | A reduce that leaves **both** legs with raw, where either remainder would be 0-cap (t97 asserts this). The full close always flattens the taker, so this never blocks a full exit. |
| Stale doc | The `legCloseCap` docstring (`K:243-245`) still says "no 1-raw dust leg with floor-cap 0 … can ever be left behind". That is now false for the leg opposite a flattened one. |

## 2. Forward existence (Q2)

**No theorem covers the fixed case.**

- `bilateralReduceCore_fwd` (`KF:618`) has an unchanged statement and premise `un : M.oiLong = M.rawBasisLong ∧
  M.oiShort = M.rawBasisShort`. Its docstring says "An ADL-reduced side is NOT proved here".
- `remCapBoth` (`KF:598`) is only the new proof step for the `&&` branch. On unreduced sides both caps equal the
  remainders, so it adds nothing for ADL.
- `core_dispatch_bilateral_reduce_close_exists` / `tradeCore_close_fwd` (TF) take `ReduceHyps.unred` (`TF:245`) with
  the same `oi = raw` restriction. The `TF` header lists "ADL-reduced sides" under "NOT proved here".
- Premises of the existing theorem: `TradeWire` / `LocalTxSetup`, legs settled (`entryK = k`, `posPnl = 0`), unreduced
  sides, `0 < qty ≤ rawBasis` on both sides, `SyncFits`, `act`, spread fits, `pay`, and an off-mark `PayerOk`.
- **Evidence for #236 is therefore** upstream LiteSVM t97 (not run by us) plus our port (§1c).
- #236's ask was: "Then prove forward existence: on any reachable state where the taker holds a position against a
  counterparty with enough raw, the full close at the taker's cap succeeds". **That ask is not met.** The issue is
  closed. See §6 for the follow-up text.

## 3. ELF and ABI (Q3)

| Core `percolator.so` | Size | sha256 |
|---|---|---|
| r16 deployed (85709e4, `frozen-85709e4/percolator.so`, checked locally) | 113,664 B | `a79323f143268571169ff496118d9e8149e0eb942297a40779e5280d0d947e26` |
| e0db2ac (pinned since 1618a1f) | 113,584 B | `29e0447831e17df0678305b6eb41f262b9768aeead363989d574a16d30d6d25f` |
| **1f5b322** | **113,584 B (unchanged)** | **`4011e5fd7354edacd207db3066d69fb5d5b793fbf87883bdebed25e9b15306a4`** |

- **Not built by us.** The size and sha are upstream's pins (`TypedCertifiedCore.lean:20-21`,
  `TypedCertifiedIndex.lean:67/82`). The size is the same while the sha changed, which fits a one-branch edit.
- **The other 11 pins are unchanged** (insurance `2e5dab47…`, vault `860dec79…`, and the rest as in
  REVIEW-dae6a4c §2).
- **Behavioural diff vs e0db2ac:** only §1a. A mode-1 reduce (also the mode-4 `cBoth` step, Op 11 and Op 23) that
  flattens one leg no longer fails 103 on the other leg's 0-cap remainder. Every input that succeeded before succeeds
  with the same post-state.
- **Behavioural diff vs r16 (85709e4).** The full `85709e4..1f5b322` diff of the program sources is:
  - `Core/Kernels.lean`: the #236 change, plus an import (`LeanSVM` → `LeanSVM.Math`);
  - `Core/SimpleOps.lean`: Op 14 regenerated from `windDownAction`. REVIEW-e4589eb found the same order, checks and
    codes (upstream `start_unpack` rfl);
  - `Layout.lean`: imports only;
  - the lean-svm pin `24dcb46 → 5b2e20c`, the compiler change behind −80 B (REVIEW-1618a1f).

  So by source, **#236 is the only behavioural change in Core vs r16**.
- **ABI is unchanged:**
  - there is no instruction encoding, account list, layout or error-code edit;
  - 103 `invalidParams` is still returned when both legs keep raw and either remainder is 0-cap;
  - the change only removes refusals.
- **r16 (keys burned) keeps #236.** 85709e4 has the old two-`if` check (`Kernels.lean:924`) and #192's Op 13 cap-0
  clause (`:500`). On r16, a trader in the stuck state cannot fully close against the AMM until other flow changes the
  LP's leg. Op 13 cannot help: the taker's own cap is > 0, and the LP has no dust yet.

## 4. Ledger (Q4)

**Before:** 20 same, 6 changed, 19 missing-unreviewed, 182 ok, 533 WEAKER. All 25 moved rows have their statement
text and section ctx identical (indexer `stmt_same` / `ctx_same` e0db2ac → 1f5b322). `explain_tdeps` e0db2ac →
1f5b322 gives:
- `bilateralReduceCore: e19ec9d52ec9 -> 629ed6d5d719` as the **only** changed reachable def;
- plus `expectedSha256Hex` for the three `TypedCertifiedCore` ELF rows.

The checker's printed "reachable definitions changed" lists (`closeSingleLegSide`, `handleStartWindDown`, …) are
measured against the 1fe22d9 baseline. They are not new.

| Rows | Count | Verdict | Note |
|---|---|---|---|
| `TypedCertifiedCore.certified_core_{chain_step_preserves_globalInv, refines_dispatch_ok, refines_dispatch_err}` | 3 | STRONGER, kept | ELF re-pin only |
| `TypedCertifiedCore.entry_ok_iff`, `TypedEntrypointDispatch.{entry_ok_iff, core_entrypoint_protocol}`, `TypedChainComposition.typed_of_exec`, `TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws`, op13 / op14 / op16 / op17 / op19 ×2 constructive | 11 | kept (EQUIVALENT / STRONGER / SUBSUMED-HELPER) | not about Trade mode 1 |
| 10 insurance/buffer exit rows (pinned to `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger`) | 10 | WEAKER, kept | reached through the nested Core dispatch; REVIEW-e0db2ac residual unchanged |
| `TypedTradeAndLiqSpecs.tradeCore_openImChecks` (SAME → FOUND-CHANGED) | 1 | **new entry, EQUIVALENT** → `AbstractTradeAndLiqSpecs.tradeCore_openImChecks` | premise `mode = 0`, which never reaches `bilateralReduceCore` |

- **S04 trade-close rows did not move.** `tradeDispatch_spec`, `tradeNettedCore_reducing_{offMark,multi}_exists`,
  `trader_reducing_close_forward_core_and_matcher`, `oracleAmm_and_tradeNettedCore_reducing_offMark_exists` and
  `handleTrade_bothIm` are all unpinned (`new_names = -`), so they stay WEAKER.
  - **They cannot be restored by 1f5b322:** there is no compiled forward close on ADL-reduced sides (§2).
  - The ca1d7ab residual ("LOST: all compiled forward reduce/close existence") still applies to ADL sides.
- **Side effect of the generator.** 4 MISSING/WEAKER rows (`TypedToken2022Chain.token2022_{step,trace}_preserves_globalInv`,
  `TypedMultiMarketOutageExit.op10_refreshLeg_constructive`, `TypedMode4BothImOp11.handleTrade_bothIm`) had only their
  informational `reviewed_fp` refreshed. These are fingerprints of same-short-name candidates, which moved for the same
  `bilateralReduceCore` reason. Their verdict and reason are unchanged, and the checker did not flag them.
- **After:** 20 same, 0 changed, 0 missing-unreviewed, 197 ok, 543 WEAKER. `replacements.tsv` diff against e0db2ac:
  - 1 row added;
  - 24 rows with a refreshed pin and reason;
  - 4 rows with only `reviewed_fp` refreshed;
  - the other 711 rows change only `reviewed_at`;
  - no verdict changed.

## 5. LOC and slop

| | e0db2ac | 1f5b322 | Change |
|---|---|---|---|
| Verify | 43,180 | **43,191** | **+11** (`PromiseCoreKernelFwd` +26 / −15; 2 pin lines ±0) |
| Implementation | 13,144 | 13,143 | −1 |

- Verify is 3,191 over the 40K goal. This commit is not slop: the +11 is the `remCap_step` / `remCapBoth` split that
  the `&&` needs.
- **Forbidden constructs:** the added lines contain no `sorry` / `axiom` / `admit` / `native_decide` /
  `implemented_by` / `extern` / `unsafe`.
- **Docs:** PROOFS / INVARIANTS / README are anchor shifts only. PROOFS §4.6 still describes the reduce scope as
  "on unreduced sides", which is accurate. **No doc states the new 0-cap-remainder behaviour**, and the `legCloseCap`
  docstring contradicts it (§1d).

## 6. Distinct finding (suggested text for the user to post, if they choose)

> **[proof] #236 follow-up: no forward-existence theorem for mode-1 close on ADL-reduced sides; legCloseCap doc now false**
>
> 1f5b322 fixes the kernel. The `&&` at `Kernels.lean:924` lets a full close succeed when the counterparty is left with
> a 0-cap remainder; t97 checks this. #236's second ask is still open: *"prove forward existence: on any reachable state
> where the taker holds a position against a counterparty with enough raw, the full close at the taker's cap succeeds"*.
> - `bilateralReduceCore_fwd` (`PromiseCoreKernelFwd.lean:618`) and `ReduceHyps.unred` (`PromiseCoreTradeFwd.lean:245`)
>   still require `oi = raw` on both sides, which excludes exactly the ADL states of #236.
> - The S04 forward-close rows of #200 stay WEAKER.
>
> Ask:
> - (a) Generalize `bilateralReduceCore_fwd` / `ReduceHyps` to `0 < oi ≤ raw` with `qty = legCloseCap(taker) ≤
>   legCloseCap(counterparty)`. On paper the side conditions hold: `⌈q(raw−oi)/oi⌉ ≤ raw−oi` and
>   `⌈r(raw−oi)/raw⌉ ≤ raw−oi` discharge the `oi' ≤ raw'` require.
> - (b) Conclude the counterparty's post-remainder, including that it may be 0-cap, and that Op 13 clears it on
>   ACTIVE/WINDDOWN.
> - (c) Fix the `legCloseCap` docstring (`Kernels.lean:243-245`), which still says no 0-cap dust leg "can ever be left
>   behind".
>
> Lost user guarantee until then: "a trader can always fully close against the AMM after an ADL" is tested, not proved.

**Ops (ours, not an upstream issue):**
- r16 keeps #236 (keys burned).
- On any future round built from 1f5b322 or later, the keeper should crank Op 13 on 0-cap legs of the vault/LP
  portfolio. Until then, closes from the other side on that leg fail (cap 0), and a last-LP full drain trips the
  vault's open-position withdraw gate.

## 7. Verdict

1. **#236 fixed? Yes, by source, for the full close at the taker's cap** (Op 11 / mode 4 / Op 23, all through the same
   kernel). Upstream t97 covers the exact smallest case; we did not run it. Our port finds 0 refusals in 227,949
   states, and accounting is untouched.
2. **New risk: low.** A flattened counterpart can leave the other leg with a counted, margined 0-cap remainder,
   cleared by permissionless Op 13. Only consenting mode-1 counterparties are affected; for the AMM that means a keeper
   crank. There is no money gap.
3. **Proof: no forward theorem for ADL sides.** The S04 rows stay WEAKER. #236's proof ask is unmet (§6).
4. **ELF:** Core re-pinned 113,584 B / `4011e5fd…06a4`, not built by us. ABI unchanged. #236 is the only Core
   behavioural change vs r16.
5. **Ledger:** 0 restored, 0 weakened. 25 rows re-pinned; 1 new EQUIVALENT entry.
6. **Deploy relevance:** live r16 cannot be fixed (keys burned). A trader stuck in this state on r16 waits for other
   flow; the LP / other shorts trading changes the LP leg. The fix is worth carrying into the next round, under the
   new-ids rule with a devnet rehearsal. Add an Op 13 dust crank on the vault portfolio to the keeper before that round.

## Files

- `proof-ledger/REVIEW-1f5b322.md` (this file).
- `proof-ledger/make_replacements.py`: new section `e0db2ac..1f5b322`. It re-adds the 24 stale rows with the same
  names and verdicts, refreshes the reason (`_PJ` / `_BR` / `_EL`), and adds the `tradeCore_openImChecks` EQUIVALENT
  entry.
- `proof-ledger/replacements.tsv`: regenerated at 1f5b322.
