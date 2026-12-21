# Proof-ledger review: 4289bb8..b524fb4 ("Core DSL Wave 4": 1088277 port of Ops 0 / 2 / 4 / 13 / 17 + b524fb4 rebase / Op 13 proof order / 128,640 B pin; lean-svm 66fe2cb unchanged) vs 4289bb8
Static review (git show / diff / archive of read-bec5e1c and read-lean-svm; nothing built). 29 files, +6,710 / −2,428. **Program source:** `SimpleOps` (Ops 0 / 2 / 4), `TradeAndLiqOps` (Ops 13 / 17), new `Impl/AdminOpsDsl` and `Impl/InitOpsDsl`. `Kernels`, `Dispatch`, `Layout` and `TypedAccounts` unchanged. No `sorry` / `axiom` / `native_decide` / `maxHeartbeats` added. **Only b524fb4 is a consistent tree:** 1088277 changes the program but keeps the 122,544 `b5c0edf9` pin. b524fb4's "Op 13 guard order" is a **proof** fix: `ClearDeadLegFwdSpec` now steps the checked sub after the `nonzeroOi` require, as the code does. No Op 13 code changed in b524fb4. Everything below assumes a strict build of b524fb4.
```
BEHAVIOUR  accept sets, post-state bytes and events IDENTICAL for Ops 0 / 2 / 4 / 13 / 17: 0 new acceptance, 0 single-fault code change
           on a well-formed account; #20 flips on a wrong-kind LARGER pid-owned account; multi-fault order moves (AccountSpec per slot)
PROMISE    Op 4 + RefinesEv (forall iff, LocalTxSetup Nodup); Ops 0 / 2 / 13 / 17 statements and ALL NVs unchanged; no hard-arm witness
ELF        122,544 b5c0edf9 -> 128,640 23910543 (+6,096 B = +762 insns, helpers 84 -> 83, spills 579 -> 633); upstream pin, NOT reproduced
LEDGER     before 18/5/35/182/520; after 18/0/0/213/529; 31 stale pins: 29 statement + ctx identical, 1 binder rename, 1 reviewed (below)
AUDIT LOC  Audit 1635 -> 1637, Impl 1504 -> 1894, ProgImpl 1726 -> 1559, Proofs 32938 -> 32282, Verify 63079 -> 67472 (raw +4,651)
```
## 1. Behaviour (Q1)
- **Op 4: body-on-DSL** (`unpack2` + one `VerifiedHandlerEv`, silent). Same checks and codes: ix ≥ 18 (IID); mkt writable / owned / ≥ 464 / MAGIC_MARKET (100) / == 464 (IAD); oracleAuth signs; ACTIVE (101); `oracleAuth` field = signer (unauthorized); clock; `cur > last` (oracleSameSlot); `0 < p ≤ MAX_PRICE`. The empty-market snap requires fund 0 / 0. The clamp is `diff ≤ old·eff/10⁴`, where eff is maxMove halved at dt = 1. The funding gate: fundingCfg = 0 requires 0 / 0; otherwise `sign ≤ 1 ∧ fE6 ≤ min(remBudget, old·cap·100·min(dt, 10·8h)/(10⁶·8h))`. Then the notional check (oiLimitExceeded). The netLong / netDelta tables match case by case. The winner credit is `oiW·dK/rW` (floor) and the loser debit `oiL·dK/rL` (ceil), with checked k add / sub (`arithmeticOverflow`, as in the generated `add_` / `sub_`). Premium decay is the same function. When netDelta = 0 the new code rewrites kL / kS unchanged: byte-identical.
- **Op 0: split.** It runs `initDexCheckHandler`, then the **hand-written** `requireCollateralMint` (Token-2022 KYC / PermanentDelegate policy, same args) and the 4 hand CPIs (transfer / allocate / assign with seeds `["dvlt", dex, bump]` / InitializeAccount3), then `initDexWriteHandler`. The fresh tag is u32@0 = 0, as in `checkUninitErr`. The token-program check is key-only before and after. The 17 genesis words reproduce the old zero-fill and set (bump / decimals / freeze in bytes 5–7, version 0).
- **Op 2: near-body.** It runs `createMarketValidateHandler`, then `createMarketInitHandler`. The `rewardRecipient` / `insuranceAuth` / `bufferAuth` copies stay **hand-written**. The guard order is the same down to the k5 / liqAtP5 envelope and the funding cfg. maxFrontBps is read as u64@115 >> 48, which equals u16@121. The tradeFee key test (`OR` of 4 words, 0 if ix < 113) equals the old len + `pubkeyIsZero`. The 58 words cover 0..464 exactly once. mid is re-read as `nextMarketId − 1` after stage 1 wrote it (checked).
- **Op 13: close step only on the DSL.** The prefix, `settleAndRefreshLeg` (shortfall → buffer, ACTIVE → WINDDOWN at buffer 0), the freshness loop, sync and free stay hand-written and unchanged. The DSL re-reads side / rawB / leg word after settle; none of the settle kernels writes side or rawBasis. It closes with the **pre-settle** status `st`, as before. **Guard order:** only the WINDDOWN arm moved: `mulDiv rawB·oi/raw` now runs before `raw − rawB`. Both fail only when rawB > raw (an invariant violation), and both return `arithmeticOverflow`, so the change is **unobservable** (not even multi-fault).
- **Op 17: payout on the DSL.** `unpack3` replaces `DexMarketPortfolioAccs.unpack`, which is the same parseStrict3 + `aliasedAccounts`. The payout is `pay = posPnl·num/den` (floor, 0 if den = 0 or posPnl = 0), then the same 4 checked book moves plus `totalPosPnl −= posPnl` and posPnl := 0. `freeLegIfEmpty` and `sweepResolvedDust` (the last-winner dust / orphan sweep) stay **hand-written** after the payout. The leg search is first-match in both (`findMapList`).
- **Code flips, none an acceptance:**
  - (a) #20 class, a larger pid-owned account of the wrong kind:
    - 100 instead of IAD: Market / Portfolio as the Op 2 / 17 dex; Portfolio as the Op 4 / 17 mkt.
    - accountAlreadyInitialized instead of IAD: an initialized larger account as the Op 0 dex or the Op 2 mkt.
  - (b) Multi-fault order. Checks are now per slot (writable → owner → size → tag), not grouped: the Op 4 signer after mkt, the Op 0 admin after dex, and Op 17's 3 writables interleaved.
  - Events: all silent (default `none`), no new log line.
- **ELF and CU.** The ELF is +762 insns, inferred from the source:
  - explicit word stores instead of `zeroWordsRun` (58 for Op 2, 17 for Op 0);
  - Op 2 stage 2 re-reads 9 args;
  - an extra size check per slot;
  - the 8× unrolled leg search, now run **twice** in Ops 13 and 17;
  - 3 redundant distinct pairs in Op 17;
  - +54 spills.

  AUDIT.md now lists post-port CU only: Op 4 660 (8× 5,560), Op 0 5,346, Op 2 945, Op 13 1,355, Op 17 not measured. 4289bb8 has no baseline for these five ops, so the delta is not measurable statically. **Keeper:** `pyth-keeper.ts` requests a fixed `PYTH_POST_CU.adapterCrank` = 40,000 (+ nonce), and priority fees are charged on that limit, so the keeper's cost does not change while Op 4 stays far under 40k. Only `percolator.so` moved (vault / insurance / reward pins unchanged).
- **Devnet smoke, b524fb4 Core vs 4289bb8 Core (b5c0edf9) as control.** Diff the bytes of all accounts, the logs, the codes and the CU per path.
  - **Op 4, through the keeper's shape** (adapter Crank `[cfg w, mkt w, feed, oracleAuth PDA, percolator]` → CPI Core Op 4 `[mkt w, auth signer]`, ix 18 B):
    - (1) empty-market snap;
    - (2) move at dt = 1 (half clamp) and at dt ≥ 2; exactly at the clamp, and clamp + 1 → oracleClamp;
    - (3) fundingCfg ≠ 0: fE6 = cap (accept), cap + 1, sign 2 → oracleClamp; fundingCfg = 0 with fund ≠ 0 → oracleClamp;
    - (4) up + opposing funding with diff < fE6 (side flips); down + funding; equal price + funding;
    - (5) premium decay (cfg slots > dt);
    - (6) same slot → oracleSameSlot; foreign signer → unauthorized; WINDDOWN → invalidStatus; price 0 / > MAX → invalidParams; notional > MAX → oiLimitExceeded.
  - **Op 0:**
    - (7) a classic mint with freeze 0, and a Token-2022 KYC mint (PermanentDelegate + DefaultAccountState) with freeze 1;
    - (8) rejects: ix 11 B; unsigned admin; read-only vault; signer vault; initialized / 135 / 137 B / foreign dex; a wrong token program or system program; freeze 2; rent < 2,039,280; a freeze-authority mint with freeze 0; a decimals mismatch.
  - **Op 2:**
    - (9) ix 81 / 113 / 121 / 123 / 155 / 187 B; byte-compare all 464 bytes plus nextMarketId;
    - (10) each parameter at its bound and bound + 1 (minMm, maxFront 10,000 / 10,001, tradeFee without key, price, staleness, mm / im, liqFee, maxMove 1,500 / 1,501, the k5 envelope, maxOi, fundingCfg cap, initial notional); mint mismatch; initialized mkt.
  - **Op 13:**
    - (11) ACTIVE: a zero-OI side, a cap = 0 dust leg, and cap > 0 → nonzeroOi;
    - (12) WINDDOWN: pro-rata, and the rawB = raw snap;
    - (13) a **settlement loss with buffer > 0** (charge) and **with buffer = 0** (the tx flips the market to WINDDOWN but closes on the ACTIVE arm); trailing markets when sf > 0;
    - (14) RESOLVED → 101; a flat leg → invalidSide; no leg → legNotFound.
  - **Op 17:**
    - (15) a **haircut** claim (rPool < totPnl);
    - (16) the **last winner** (totPnl = posPnl → sweep) × {ins + rew, ins, rew, neither} auth;
    - (17) posPnl = 0; lockedMm > 0 (the leg is kept);
    - (18) ACTIVE → 101; side or raw ≠ 0 → nonzeroOi; foreign dex → 127; dup accounts → aliasedAccounts.
  - **Expected divergences only:** (19) the (a) flips; (20) the (b) multi-fault pairs.
## 2. Promises (Q2)
- **Op 4: STRONGER.** `UpdateOracleAuthAndBudget` gains `RefinesEv IxOp.updateOracle updateOracleHandler Chain.slot`: success ↔ Enabled, and the post-state is exactly the model's 5 words. That is a ∀ iff from the declaration, with rejects and the exact clamp / funding / side-pay. The old backward budget and frame are kept.
- **Ops 0 / 2 / 13 / 17: the Audit text is unchanged.** They remain backward plus reject. Op 17's payout is exact: `p1.capital = p0 + pay`, `pay = resolvedPayoutNat`, with the last-winner arm `(d1, m1) = resolvedDustSweep`. Op 13 states the exact side step (`clearDeadLegMktStep`) but no settlement amount or shortfall provenance (#178 / #182). Forward exists only in Verify (`op13` / `op17_*_constructive`, the new `claimPayout_run_forward` / `clearDeadLegClose_fwd`). No iff, because the bodies are split.
- **Witnesses: unchanged, and none on a hard arm.**
  - Op 4 NV: an empty-market 0 / 0 snap; no clamp, no funding.
  - Op 17 NV: num / den = 1 / 1, pay 4 of totalPosPnl 10; no haircut, not the last winner.
  - Op 13 NV: entryK = k; no settlement, the dex unchanged, no shortfall.
  - Op 2: the 3 authority keys are in neither the DSL model nor the promise.
## 3. Ledger, "21/21" and audit LOC (Q3, Q4)
- **Re-pin.** `make_replacements.py` (4289bb8..b524fb4 section) checks all 31 stale pins at 4289bb8 vs b524fb4.
  - 29 are statement- and context-identical by script. Their changed reachable defs are the 5 handlers plus their AdminOps / InitOps helpers and `expectedElf*`; `applySidePay` / `winnerGainK` / `oraclePremium` / `checkFreshAccount` / `checkFundingCfg` / `checkSysProg` are no longer reached.
  - `op17_claimResolved_constructive`: an unused binder renamed `win` → `_win` (checked by script).
  - `handleClearDeadLeg_spec` lost `side ≠ FLAT`, `0 < raw`, `set_side` / `set_rawBasis` and `count + 1 = activeLegs` to an opaque `clearDeadLegCloseHandler.run`. The row now pins it together with `clearDeadLegClose_ctx` (flatten, activeLegs − 1, 1 ≤ activeLegs) and the unchanged Audit `clearDeadLegSettlesAndClears_proved`: EQUIVALENT, split across 3 theorems.
  - Restores: 0 (529 WEAKER vs 44 new / changed theorems). 4 public theorems are gone, none pinned. Result: 18 / 0 / 0 / 213 / 529 at b524fb4.
- **"21/21 on DSL" is true only as "every op calls a DSL handler".** By body:
  - full: 13 (4, 5, 6, 7, 8, 9, 14, 16, 19, 21, 22, 24, 25);
  - near-full: 1 (Op 2, 3 hand key copies);
  - split: 3 (Op 0: CPIs and mint guard hand-written; Op 13: close step only, settle hand-written; Op 17: free and sweep hand-written);
  - header-level: 4 (10, 11, 12, 23).
- **LOC** (stripped counter; it reproduces 4289bb8 and a989425 exactly):
  - Audit +2 (import + RefinesEv).
  - Impl +390: AdminOpsDsl 192 (Op 4 70, Op 17 58, Op 13 58) and InitOpsDsl 198 (Op 0 47, Op 2 91, shared 55, of which optArg 43).
  - ProgImpl −167 (SimpleOps −158, TradeAndLiqOps −9); Impl + ProgImpl +223.
  - Proofs −656; Verify +4,393. `track.tsv`: the insurance surface is 5,636 → 5,831.
## 4. DSL blockers outside #128 items 1–36 (Q5)
- **Numbering fix:** in the issue, 34 = self-authority TransferChecked, 35 = silent close, 36 = generic blocks. REVIEW-4289bb8 called them 34 / 35; the dsl-port rows are fixed.
- **Not new, needs a pin bump:** lean-svm main 8e28b46 ships #28 DslIxOpt (`ixOptU64` / `ixOptPubkey` / `argByteAt`, which replace `optArgU64` / `optArgPubkeyOr` / `arg &&& 0xFF` and would put Op 2's keys in the model), #29 `unpack6`, and #30 `VerifiedTailHandler`. Percolator still pins 66fe2cb.
- **New #37: stage composition and dataflow.** No DSL stage can take a previous stage's outputs or guards. As a result:
  - Op 2 stage 2 re-reads 9 args and `nextMarketId − 1` and re-checks maxFront;
  - Op 0's write stage, Op 13's close and Op 2's init have `specs = []`, so there is no generic `Safe` and their runs are proved by hand.
- **New #38: a run-level lemma kit for stages that do not start at the parse prefix.** It should cover `AccountSpec.check` run ↔ eval, the Query step lemmas and `findMapList` run_iff. Today these are re-proved per op: `freshSpec` / `dexSpec` / `progSpec_check_ok` 159, `q*_run_ok` / `q*_fwd` 82, `findLegIdx{2,3}_run_iff` 2 × 103.
## 5. Optimizations (Q6) and Verify +4,651 (coordinator)
- **Verify raw +4,651 by group** (stripped +4,393): 4 DslSpec bridges 3,121 (2,923), 2 FwdSpec 717 (670), Op 4 re-proofs in AbstractSimpleSpecs / TypedOracleAdapterSpecs 509 (497), promise glue 304 (303). **Avoidable, stripped:**
  - (i) exact duplicates, ≈ 285:
    - `writeU64_mem_byte` / `readU64_mem_byte` / `readU64_congr` × 2: 81;
    - `findLegIdx2` / `3_run_iff`, `matchLegAt*_run_iff` and `leg_ptr_eq*`: 133;
    - `scalar_bind` / `req` / `mulDiv` / `cond_eval_ok` × 2: 35;
    - `check_run_iff`, `progSpec` fwd / back, add / sub variants: ≈ 36.
  - (ii) SDK material re-proved in the app, ≈ 590: the AccountSpec / Query run lemmas (#38), generic Writes / memory lemmas in InitDexDslSpec ≈ 160, `optArg*_run_ok` 23 (#28), `getClockSlot_ok` 90.
  - (iii) run proofs that the SDK's `performs` / `backward_ok` give from the already-proved `claimPayout_bounded` / `_safe` and `updateOracle_bounded` / `_safe`, ≈ 620: `claimPayout_{specs,tail,body,compute}_ok`, `run_backward`, `run_forward`; `updateOracle_backward`, `oracleCompute_ok`, `post_of_frame`.
  - (iv) Op 4 old specs (`oracle_effect` 158, `core_op4_oracle_auth_and_clamp` 143), derivable from the new RefinesEv + model eval, ≈ 300.

  **Removable now: ≈ 1,800 (41%).** A further ≈ 1,200 (`initDex*` / `createMarket*` / `*_writeWords_spec` 668 and the Op 13 ctx / fwd ≈ 520) exist only to feed the old TypedWorld `handle*_spec` chain. They go when C13 / Verify consume the DSL models (#6), for a total ≈ 3,000 (68%).
- **Code:**
  - `adminDexSpec` duplicates `TradeDsl.dexSpec`; `checkedAddScalar` (+ an 18-line lemma) duplicates `Scalar.add` (same checkedAdd64 / code).
  - Merge `matchLegAt` / `matchLegAt2` / `findLegIdx2` / `3` into one slot-parametric lookup.
  - Pass slotIdx instead of searching legs twice (Ops 13 and 17).
  - Merge Op 2's two stages into one `VerifiedHandlerNEv 2` with `ixOptPubkey`.
  - Zero-fill writes (#36) instead of 75 explicit zero `put`s.
  - Drop Op 17's 3 distinct pairs.
  - Reuse the Op 16 sweep compute for Op 17 (the sweep is still in 4 copies).
  - Port Op 12's `closeSingleLegSide` to `clearCloseCompute`; the close math now exists twice.
- **Dead hand-written code:** `Kernels.checkFundingCfg` (5), `checkSysProg` (3), `checkAllLegsFlatLoop` (18, since 4289bb8) plus their Verify specs.
## 6. Suggested #247 comment (Q7)
> **#247, Core DSL Wave 4 (1088277 + b524fb4), static.**
> **Behaviour:** Ops 0 / 2 / 4 / 13 / 17 keep their accept sets, post-state bytes and events. The Op 13 "guard order" moves a mulDiv ahead of a sub in the WINDDOWN arm; both fail only when rawB > raw, with the same `arithmeticOverflow`, so it is unobservable. The only code changes: a larger account of the wrong kind now returns 100 / accountAlreadyInitialized instead of IAD (#20), and multi-fault order moves. 1088277 alone kept the stale 122,544 pin; please post a strict build and a LiteSVM run at b524fb4, with the pre-port CU for these 5 ops.
> **"21/21" by body:** 13 full + Op 2 (the 3 authority-key copies are hand-written and outside both the model and the promise) + 3 split (Op 0 CPIs / mint guard, the Op 13 settle path, the Op 17 free + sweep) + 4 header-level.
> **Promises:** only Op 4 gains an iff (RefinesEv). Ops 0 / 2 / 13 / 17 Audit text and all NVs are unchanged. Please add witnesses on the hard arms: a clamped update with funding, a haircut claim, a last-winner sweep, and a nonzero settlement shortfall.
> **Size:** ELF +6,096 B; legs are searched twice in Ops 13 and 17; Op 2 re-reads its args. Verify +4,651: ≈ 1,800 is removable now (duplicate lemmas, SDK run lemmas, `performs` / `backward_ok`, Op 4 old specs via RefinesEv).
> **Pin:** bump lean-svm to 8e28b46 for #28 / #29 / #30.
> **New:** #37 (stage dataflow), #38 (a run-level lemma kit).
Files: this review; `make_replacements.py` (4289bb8..b524fb4) + `replacements.tsv`; `audit-surface/{core-track,track,dsl-port}.tsv`.
