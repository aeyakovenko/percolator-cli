# Proof-ledger review: 61e4f58 → 17e495c (lean-svm a35d0e9 unchanged): P36 H2, Core Ops 10 / 11 / 23 promised over the hand-written dispatch
One commit, **17e495c** "P36 H2", 12 files, +5,673 / −2. It only adds: the −2 are the `AllPromises` / `audit_complete` tails. **New:** `Core/Audit/TradeAndLiq` (373 lines); `Core/Proofs/{TradeAndLiq, TradeAndLiqHelpers, TradeOps, TradeMatcher, TradeMatcherNV, TradeMatcherCpiNV, TradeMatcherTailNV}`; `Core/Abi/TradeAndLiq` (10 `#guard`s). **Touched:** `Audit/Core`, `Proofs/Core`, `Check` (imports and bundle only). **Unchanged:** every program module (`SimpleOps`, `TradeAndLiqOps`, `Dispatch`, `Kernels`, `Impl/`), the pins, Verify, ZTS.md, PROOFS.md, AUDIT_CORE.md and the manifest. No `sorry` / `axiom` / `native_decide`. **Nothing compiled here.**
```
LEDGER 17e495c: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (= 61e4f58, no re-pin)
AUDIT  17e495cf a35d0e97: insurance surface 5208 (=), P1 822, 83 promises, 72 no-witness, 7 upstream Audit/ files
CORE   Impl 326 (=), Audit 1452 -> 1738 (+286), Proofs 11403 -> 16277 (+4874), Abi 482 -> 627; coverage 20 / 21; DSL-compiled 2 / 21
```
Abbrev: TL `Core/Audit/TradeAndLiq`, TO `Core/Proofs/TradeOps`, TLH `Core/Proofs/TradeAndLiqHelpers`, TM `Core/Proofs/TradeMatcher`, TMC / TMN / TMT `TradeMatcher{CpiNV,NV,TailNV}`, TAbi `Core/Abi/TradeAndLiq`, PCC `Verify/PromiseCoreCranksFwd`, PCT `Verify/PromiseCoreTradeFwd`, WHT `Verify/PromiseCoreWaveHandlersTrade`, AW `Core/Audit/Withdraw`.
**Headline.**
- **Not DSL-as-source, and not the riskiest op.** Ops 10 / 11 / 23 are backward promises over the hand-written `TradeAndLiqOps` handlers, re-derived from the existing Verify wave-handler relations (`DM` / `TR`). `Impl/` and the ELF are unchanged, and Op 12 is still missing (20 / 21).
- **The promises are invariant facts, not the trade story.** They cover auth, linkage, the frame, the 5-bucket sum, frozen rules and the header margin ledger. They say nothing about positions, price, fees or margin.
- **Cost:** Audit holds at about 95 lines per op. Proofs cost about 1,625 lines per op, 2.7× the P35 H2 rate; the Op 23 witness alone is 2,777 lines.
## 1. Ops 10 / 11 / 23 (Q1)
- **Shape:** direct `coreOk` / `runCore` over the real `Core.dispatch`, with no `unroll_handler` and no `Impl/` handler. Op 23 is stated and proved for every `hCpi`, so for the stated facts the matcher is a fully arbitrary counterparty. Premises are tx bounds + `Live` only; none hides program behaviour. Op 10 takes `LocalTxSetup` (Nodup keys) although its proof uses only `S.bounds` (TO:273). Ops 11 / 23 take `AgaveTxBounds`.
- **Trade, Op 11 (TL:159).**
  - **Proved:** both owners equal the header owners and signed; the two portfolios are distinct; market and portfolios link to the dex; the 5-bucket sum is unchanged; `dexSolvent` pre → post (this follows from the sum plus the frozen `vaultBalance`); `mktRulesFrozen`; portfolio magic / dex kept; `pflTotalsExact` pre → post on both sides; nothing outside {dex, mkt, pflL, pflS} changes.
  - **Not stated:**
    - **Exact books:** qty, OI, `rawBasis`, capital, fee and PnL. Only the bucket sum is fixed, so each bucket can move.
    - **Price:** no `execPrice` clamp against the mark, no oracle freshness, no status gate.
    - **Margin:** no IM / MM after the trade, for either party.
    - **Header:** "identity" is magic + dex only, so owner, `matcherCtx` and the other legs are not kept. A handler that moved all of pflL's capital to pflS would satisfy the promise.
- **TradeWithMatcher, Op 23 (TL:211).** **Proved:** the taker signed; the LP pinned a non-zero `matcherCtx`, owned by an executable `matcherProg ≠ pid`; `1 ≤ k ≤ 8`; every market links to the dex with frozen rules; plus the same bucket, ledger and frame facts. **Not stated:** nothing binds `limitPrice`, `maxQty`, `takerIsLong` or the matcher's returned fill, so no bound on the counterparty is named; no IM for the taker or the LP; the same books gap as Op 11.
- **RefreshLeg, Op 10 (TL:112).** **Proved:** linkage; status ∈ {ACTIVE, WINDDOWN}; the bucket sum; frozen rules; `pflTotalsExact` pre → post (equal to Verify `PflExact`, TLH:147); the frame. **Not stated:** which leg was refreshed, `lastRefreshSlot`, the settlement amount, any `posPnl` / capital move, the bankrupt shortfall → buffer branch. `MktGlobalInv`, `InsRel`, `BufRel` and the `DexTrace` step kinds are all in `DM` (WHT:154) but were dropped.
- **Witnesses.**
  - **Op 10 NV:** goes through `op10_refreshLeg_constructive` (PCC:488), which requires `posPnl = 0 ∧ entryK = kSide`. That is an already-settled leg: no settlement and no bankrupt arm.
  - **Op 11 NV** (`partial_witness`, PCT:478): a harder arm, with open legs, an off-mark price (200 vs mark 100), a partial reduce and the short side closing. But in `wDex` every bucket is 0 while each portfolio holds capital 5, an unreachable state, so the bucket conjunct is 0 = 0. There is no opening, IM-gated trade, and the NV omits `dexSolvent` / `pflTotalsExact`.
  - **Op 23 NV:** a real matcher fill (the stub writes qty 1 @ 200 into the ctx), k = 1, reducing, on the same `wDex`.
  - **Reject NVs:** one arm each. Op 10's is the bad `optFlag` arm, not the resolved one; Ops 11 / 23 cover unsigned only. The resolved, `matcherCtx` and alias arms exist only as `#guard`s (TAbi:71 / 188 / 200, compiled eval).
## 2. Op 12 and coverage (Q2)
- **Op 12 Liquidate is not ported**, neither as a promise nor in the DSL, although the owner asked for it first ("12, then 11 / 23, then 10"; the 15:02Z plan said `c2-w5` "lands next once Astra-clean"). Coverage is **20 / 21**: ops 0, 2, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 16, 17, 19, 21, 22, 23, 24, 25 (missing: 12). Compiled from the DSL: 2 / 21 (14, 22). Impl mirrors: 5 (6, 7, 8, 14, 22).
## 3. "3 Astra findings" and "lazy split" (Q3)
- The commit is one squashed, purely additive change, and ZTS.md is untouched, so **the three Astra findings cannot be identified from the repo**; they are presumably fixes inside the new files. No existing statement changed (the only old-file edits are bundle tails), so **nothing was weakened**. "Lazy split" means the Op 23 proof is cut into 4 files (TM → TMC → TMT → TMN) plus a 15-line aggregator. It has no effect on any statement.
## 4. Audit LOC (Q4)
- **Audit 1452 → 1738 (+286):** TL 279 + `Audit/Core` 7. Per op: Op 10 64 (35 + NV 29), Op 11 65 (38 + 27), Op 23 83 (54 + 29), shared 74 (predicates / metas / ix 59, bundles 15). That is **about 95 per op, flat against 91.5**: the heavy ops do not blow up Audit, but only because the promises are thin; a real trade story (books, clamp, IM) costs more. **Impl 326 (=).**
- **Proofs 11403 → 16277 (+4874):** TO 876 (Ops 10 + 11), TLH 409, Op 23 3,569 (TM 792, TMC 940, TMN 1065, TMT 772), glue 20. That is **about 1,625 per op, against about 594 at 2899161**. Abi 482 → 627.
- **Rows:** core-track `17e495cf 1738 326 20/21`; track `17e495cf a35d0e97 5208 822 83 72 7` (`audit_surface.py` re-run, insurance surface unchanged).
## 5. Ledger (Q5)
- Nothing changed: no pinned name or reachable definition moved, so nothing was re-pinned. **Strict restores checked and refused:**
  - `dispatch_refreshLeg_active_exists`: it is universal Op 10 liveness; the new NV is one fixture.
  - `dispatch_op11_bothIm`, `handleTrade_bothIm`, `handleTradeWithMatcher_bothIm`, `_h2b_im_enforced`: the new promises have no IM conjunct.
  - `handleTradeWithMatcher_binds_limit_and_buy` (nothing binds the limit); `applyExecSpread_clamp_band`, `handleTrade_open_arm_spread_band`, `tradeCore_mode0_spread_band` (no clamp); `tradeDispatch_spec` (no IM).
  - `handleTradeWithMatcher_pres`: a `w.Inv` step; the new promises give the sum + ledger only. The 4 `*_counter_frame` rows (trade, matcher, matcher-first, refresh): `buffer` / `cumBadDebtPaid` are not in `mktRulesFrozen`. `tradeWithMatcher_preserves_flat_nondelegated` is PARTIAL: the new promise needs `Live`, and its frame excludes the dex / market keys while exporting no dex or market magic.
  - `compiled_settleAndRefreshLeg_preserves_debt`: no settlement is stated.
- Verify **+0** (no Verify file in the diff): 60,767.
## 6. ELF (Q6)
- **Unchanged by construction.** No program module, emitter or pin is in the diff, so the core stays 115,168 B / `5fcad54f` (61e4f58, already devnet-smoked). There is no smoke to plan; ask main for a strict build of the proofs.
## 7. Earlier items (Q7)
- **All still open; their files are untouched:** the P6 antecedent (AW:95); the Op 13 settlement promise (Op 10 now has the same gap); the Op 17 last-winner witness (#249); no `Core/AUDIT.md` (AUDIT_CORE.md is stale); the #252 `insFronted` dilution. The 61e4f58 items (legacy re-peel, generic entry, `sol_log_64`, `WindDown.permissionless`) are also unchanged.
## 8. Optimizations (Q8; measured at 17e495c)
| item | measured | est. |
|---|---|---|
| The Op 23 NV is a hand symexec through the CPI (TMC / TMN / TMT). Instead: `decide +kernel` on `coreOkWithCpi` for the fixture (the stub is computable), then the universal promise gives the post-state, as at `Proofs/AdminAndOracle:553` (untested through the CPI path) | 2,777 | ~−2,600 |
| A fourth copy of the route / `coreOk` / `coreFail` helpers, in no-CPI and CPI pairs (TLH:162-190, 349-396 ≡ `Proofs/AdminAndOracle:62`, `Proofs/WindDown:43`, `Proofs/BufferAndIns`) | ~75 | ~−50 |
| Generic SolanaM lemmas re-proved (TMT:178-210 `store*_ok` / `load*_ok` / `solanaM_bind_ok` ≡ lean-svm `CpiInvokeAuto.store*_ok`, `Specs.*_ok_iff`, `CheckedDispatchPrelude.bind_ok`) | ~35 | −35 |
| Audit: one `pflKept p0 p'` (magic, dex, ledger) plus a list-membership frame `k ∉ keys` across the 3 ops | ~24 | ~−15 Audit |
| Free strengthenings: Op 10 `LocalTxSetup` → `AgaveTxBounds`; export the `DM` / `TR` fields already proved (`MktGlobalInv`, `InsRel`, `BufRel`, `DexTrace`) | 0 proof | +~10 Audit |
## 9. Suggested #247 comment
> **17e495c (P36 H2)**, statement-level. **Landed:** Ops 10 / 11 / 23 as backward promises directly over the hand-written `Core.dispatch` (not DSL-as-source; `Impl/` and the ELF are unchanged, still 115,168 B `5fcad54f`). Core coverage is 20 / 21; 2 / 21 are compiled from the DSL. Audit 1,452 → 1,738 (about 95 per op, flat), but Proofs +4,874 (about 1,625 per op; the Op 23 witness alone is 2,777). The ledger is unchanged. The commit only adds files; the "3 Astra findings" are not identifiable, and no statement was weakened.
> - (1) **Op 12 is still missing.** It was ordered first. 10 / 11 / 23 landed before it, and on the hand-written handlers.
> - (2) **These are invariant promises, not the trade story.** Covered: owners signed, link, 5-bucket sum, frozen rules, `pflTotalsExact`, frame. Missing: exact books (qty / OI / basis / capital / fee; individual buckets are free), the `execPrice` clamp and oracle freshness, IM after the trade for both parties, header owner / `matcherCtx` kept. For Op 23, nothing binds `limitPrice` / `maxQty` / side or the fill, so the matcher bound is not a named counterparty assumption (`∀ hCpi` itself is good). For Op 10: no settlement, no bankrupt branch, and `MktGlobalInv` / `InsRel` / `BufRel` are dropped from the already-proved `DM`.
> - (3) **The witnesses sit on easy arms.** Op 10 runs through a constructive that requires `posPnl = 0` (already settled). The Op 11 / 23 fixtures have all-zero dex buckets against capital 5 per portfolio (unreachable; the bucket conjunct is 0 = 0), and both trades are reducing, with no opening / IM-gated trade. Each reject NV covers one arm (Op 10's is the flag arm, not resolved).
> - (4) Op 10 can take `AgaveTxBounds` (the proof uses `S.bounds` only). Still open: P6, the Op 13 settlement promise, the Op 17 last winner, `Core/AUDIT.md`, #252.
> - **Optimizations:** the Op 23 NV via `decide +kernel` (~−2,600); a fourth copy of the route / `coreOk` helpers (−50); SolanaM lemmas duplicated from lean-svm (−35); a shared `pflKept` / frame in Audit (−15).

Files: this review; `make_replacements.py` (comment section 61e4f58..17e495c, no row change); `audit-surface/track.tsv` +1; `audit-surface/core-track.tsv` +1.
