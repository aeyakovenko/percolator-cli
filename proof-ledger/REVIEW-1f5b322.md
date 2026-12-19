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
  - **Side effect on the AMM (new distinct finding, §6B).** If the 0-cap leg is the AMM's, then every later fill
    that needs the AMM to take the other side of that market fails until someone runs Op 13:
    - mode 1 fails 103, because the AMM's cap is 0;
    - mode 4 hands off, and mode 0 opens into the AMM's opposite-side slot, so both fail 121 `invalidSide`.

    No money is lost, and anyone can recover the AMM with one Op 13. Our keeper does not do this today.
- **The S04 rows stay WEAKER.** `bilateralReduceCore_fwd` / `ReduceHyps.unred` still require `oi = raw`, so they
  exclude exactly the ADL case.

## 1. Program change (Q1)

### 1a. The diff (`K:921-926`)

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
  separate gate on the counterparty's remainder (`settleMatcherOffersLoop`, `T:605-633`). The full close still needs
  the matcher's `fillQty` (`validateMatcherLeg`) to equal the taker's cap. A partial fill that leaves both legs with
  raw is still refused 103 if it would leave either remainder at 0 cap.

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
| Can a trader dump dust onto the AMM or others? | **Onto a consenting mode-1 counterparty only.** Op 11 needs both owners' signatures, and under Op 23 the LP is the AMM. The trader also needs an ADL-reduced side (`oi < raw`). **What the AMM/vault then experiences:** (a) **every fill that needs the AMM on the other side of that market fails** until the leg grows or is cleared. For example, with AMM short dust: a long closing against the AMM gets mode 1 → 103 (`sideCapAndRedU64`, qty ≤ cap = 0); in mode 4, `cBoth = 0` → mode-2 hand-off → `sBuy == SHORT` → **121** (`K:1082`); opening short against the AMM gets mode 0 → `sL` = SHORT → **121** (`K:963`). Fills on the AMM's own side still work (mode 0 grows the leg), and once the leg is flat or cleared, mode 4 works again. (b) The leg locks `cachedMm` / `cachedIm` ≥ the market's `minMm` (`syncLegMargins`, `K:575-576`), so the vault has `totalIm > 0` and counts as 'open': deposits need trailing market accounts (`PercolatorVault.lean:785/854`); same-slot deposit→withdraw is refused (`:1396`); and the exit gate `postIm ≤ postEq/5` (`:1345`) binds only if the vault's equity is below 5·minMm. Value at stake: less than one atom of effective OI. Op 13 re-spreads it over the other holders on that side (oi kept, raw falls). **Not a money gap.** The same 0-cap AMM state was already reachable through ADL / #192; what is new is that a trader can create it **on demand**, as a side effect of their own full close. **Ops:** our keeper's `isDeadLeg` (`src/lean/liquidator.ts:697`) only matches `oi == 0`, so it does **not** crank cap-0 dust on a live side. |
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

  So, **in the Percolator sources, #236 is the only behavioural change in Core vs r16**.
  - The lean-svm code linked into Core (`24dcb46 → 5b2e20c`) is not re-reviewed here. It is covered by the earlier
    reviews: REVIEW-1618a1f (compiler, −80 B) through REVIEW-accb07b.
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

## 6. Findings (suggested text for the user to post, if they choose)

### 6A. Reopen comment on #236 (proof half of #236's own ask, not a new issue)

> 1f5b322 fixes the kernel. The `&&` at `Kernels.lean:924` lets a full close succeed when the counterparty is left with a
> 0-cap remainder; t97 checks this. #236's second ask is still open: *"prove forward existence … the full close at the
> taker's cap succeeds"*.
> - `bilateralReduceCore_fwd` (`PromiseCoreKernelFwd.lean:618`) and `ReduceHyps.unred` (`PromiseCoreTradeFwd.lean:245`)
>   still require `oi = raw` on both sides, which excludes exactly the ADL states of #236.
> - The S04 forward-close rows of #200 stay WEAKER.
>
> Asks:
> - Generalize to `0 < oi ≤ raw` with `qty = legCloseCap(taker) ≤ legCloseCap(counterparty)`. The side conditions are
>   `⌈q(raw−oi)/oi⌉ ≤ raw−oi` and `⌈r(raw−oi)/raw⌉ ≤ raw−oi`.
> - Conclude the counterparty's possibly 0-cap remainder.
> - Fix the `legCloseCap` docstring (`Kernels.lean:243-245`, "no 1-raw dust leg … can ever be left behind"), which is
>   now false.

### 6B. New issue: a full close can leave the AMM with a 0-cap leg that blocks every opposite fill on that market

> **[liveness] After #236 (1f5b322), a full close against the AMM can leave the LP with a 0-cap leg; until Op 13 runs,
> every fill that needs the AMM on the other side of that market fails (103 / 121)**
>
> **User story.**
> - Setup: the AMM's side has been ADL'd (`oi < raw`). Trader A fully closes against the AMM (Op 23 mode 1/4).
> - Since 1f5b322 this succeeds. The LP leg keeps `rem' > 0` with `legCloseCap(rem', oi', raw') = 0`; in the #236
>   witness the LP is left short with raw 1 at oi 3 / raw 4.
> - Next, trader B sends an ordinary fill that needs the AMM on the other side of that market. If the AMM is short dust:
>   - a long closing against the AMM: mode 1 fails **103** (`sideCapAndRedU64`: qty ≤ cap = 0); mode 4 gets
>     `cBoth = 0`, then a mode-2 hand-off into the AMM's SHORT slot, which fails **121** (`Kernels.lean:1082`);
>   - a new short against the AMM: mode 0 tries to make the AMM long while its slot is SHORT, which fails **121**
>     (`Kernels.lean:963`).
> - B is refused until someone runs Op 13 `ClearDeadLeg` on the LP portfolio. Op 13 is permissionless and passes its
>   ACTIVE gate (`cap == 0`, `Kernels.lean:500`). Alternatively, other flow grows the AMM's leg on its own side.
>
> **Before vs after.**
> - Before 1f5b322, A's close was refused instead, and the AMM kept cap ≥ 1, so other longs could close against it.
> - After 1f5b322, any trader on an ADL'd market can **put the AMM into the blocked state on demand**. Before, only an
>   ADL event did that (#192).
> - No funds are at risk. The dust is less than one atom and stays counted; Op 13 re-spreads it over the other holders
>   on that side.
>
> **Ask (any one):**
> - when the remainder left on a leg by mode 1 (or by the mode-4 `cBoth` step) has `legCloseCap = 0`, clear it in the
>   same instruction with Op 13's ACTIVE-path accounting;
> - or have Op 23 / `tradeNettedCore` treat a 0-cap opposite leg as flat for hand-off and open;
> - or document that LPs and keepers must crank Op 13 after such closes.
>
> Then prove that the AMM accepts an opposite fill after the close.

**Ops (ours, not an upstream issue):**
- r16 keeps #236 (keys burned): a trader stuck in that state cannot fully close against the AMM until other flow
  changes the LP leg.
- For any round built from 1f5b322 or later, extend the keeper so the vault/LP portfolio is cleared of cap-0 dust on
  live sides. Today `isDeadLeg` matches only `oi == 0`; it needs the #192 `legCloseCapExact(...) == 0` case, which
  `planDeadLegs`'s simulator (`liquidator.ts:578`) already models. Otherwise opposite fills against the AMM fail until
  someone sends Op 13.

## 7. Verdict

1. **#236 fixed? Yes, by source, for the full close at the taker's cap** (Op 11 / mode 4 / Op 23, all through the same
   kernel). Upstream t97 covers the exact smallest case; we did not run it. Our port finds 0 refusals in 227,949
   states, and accounting is untouched.
2. **New risk: low, with no money gap. One liveness side effect (§6B).**
   - When one leg goes flat, the other leg can keep a 0-cap remainder. It is counted and margined (≥ minMm), and
     permissionless Op 13 clears it.
   - When that leg is the AMM's, every opposite fill on that market fails 103 / 121 until Op 13 runs. A trader can now
     cause this on demand.
3. **Proof: no forward theorem for ADL sides.** The S04 rows stay WEAKER. #236's proof ask is unmet (§6A).
4. **ELF:** Core re-pinned 113,584 B / `4011e5fd…06a4`, not built by us. ABI unchanged. In the Percolator sources,
   #236 is the only Core behavioural change vs r16; the lean-svm changes are covered by earlier reviews.
5. **Ledger:** 0 restored, 0 weakened. 25 rows re-pinned; 1 new EQUIVALENT entry.
6. **Deploy relevance:** live r16 cannot be fixed (keys burned). A trader stuck in this state on r16 waits for other
   flow; the LP / other shorts trading changes the LP leg. The fix is worth carrying into the next round, under the
   new-ids rule with a devnet rehearsal. Before that round, extend the keeper's `isDeadLeg` to cap-0 legs on live sides
   (§6 Ops); otherwise opposite fills against the AMM stall after such closes.

## Files

- `proof-ledger/REVIEW-1f5b322.md` (this file).
- `proof-ledger/make_replacements.py`: new section `e0db2ac..1f5b322`. It re-adds the 24 stale rows with the same
  names and verdicts, refreshes the reason (`_PJ` / `_BR` / `_EL`), and adds the `tradeCore_openImChecks` EQUIVALENT
  entry.
- `proof-ledger/replacements.tsv`: regenerated at 1f5b322.
