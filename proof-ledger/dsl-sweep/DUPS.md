# Duplication sweep: percolator-lean a3360a7 (+ lean-svm pin 8e28b46)

Static. Trees from `git archive` (percolator-lean `origin/main` a3360a76, lean-svm 8e28b467 = the
`lake-manifest.json` pin, `LeanSVM/` + `Examples/`). Paths below are under `Percolator/` unless prefixed `svm:`.
LOC = non-blank lines after stripping comments. Nothing was built.

## Method (scripts in `tools/`, outputs in `data/`)

1. `decls.py`: every top-level command of both trees (34,313 decls) is split with the `audit_surface.py`
   column-0 command splitter (comments and strings blanked), keeping the **full** span (statement + proof / body).
2. `dupscan.py`, three passes plus a name pass; clusters with no percolator-lean member are dropped (lean-svm-internal
   duplication is out of scope here):
   - **E exact:** whole span, whitespace collapsed, the decl's own short name masked; ≥ 3 lines.
     108 clusters, 1,151 duplicated lines.
   - **A alpha:** token stream with every identifier renamed to its first-occurrence index and numerals → `N`
     (renamed copies, offset twins); ≥ 60 tokens and ≥ 5 lines. 147 clusters, 2,011 lines.
   - **F fuzzy:** 5-token shingles of the raw token stream, Jaccard ≥ 0.45, candidates via ≥ 3 shared rare
     shingles, ≥ 15 lines, union-find into clusters. 212 clusters; "dup lines" here = stripped lines identical
     to the cluster's largest copy (difflib), not the whole copy.
   - **S short-name:** same last name component in ≥ 2 files (used only to find program helpers such as
     `getClockSlot`, `requireNonDup`, `mkSplTokAcct`, `withdrawCompute*`).
3. `clusters.py` merges E → A → F and **counts every decl once**: a decl already in an earlier cluster is
   removed from later ones (a cluster left with < 2 copies is dropped), and the duplicated-line figure is
   recomputed on what remains. `data/clusters-all.tsv`: 447 percolator-involving clusters (108 E, 141 A, 198 F),
   979 distinct decls. `data/clusters.tsv`: the **161 clusters with ≥ 20 duplicated lines or ≥ 3 copies
   (19 E, 28 A, 114 F; 407 distinct decls)**, each copy with file:line, LOC and the number of stripped lines
   identical to the largest copy.
4. **Recall test before trusting the scan** (all known pairs from REVIEW-b524fb4 / 4289bb8 / e48f1b4 / 9164c2e
   are found): `adminDexSpec` = `dexSpec` (E59); `writeU64_mem_byte` ×2 (F53); `readU64_congr` ×2 (E20);
   `resolvedDustSweep` = `resolveDustSweepPure` (E3); `getClockSlot` ×3 (E34); `ewo_ba_readU64_of_mem` =
   `readU64_byteArray_of_mem` (E1); `marketTransfers_*` ×3 (F22); `findLegIdx{2,3}_run_iff` (F29, found only
   after lowering the fuzzy threshold to 0.45 on raw tokens: the first alpha-shingle version missed it).
   Not found by the scan, added by hand: `checkedAddScalar` vs `Scalar.add` (different text, same lowering),
   `Kernels.sweepResolvedDust` vs the Audit sweep (program vs pure form), `mulHi64` (2 lines, below the
   3-line floor), the 1-2 line helpers `satAdd64` / `requireNonDup` / `pubkeyIsZero`.
5. **Filing is per family, not per cluster** (161 one-cluster issues would bury the fixes): a family
   (`tools/families.py`, rendered by `tools/gen_dups.py`) groups clusters whose copies share one home and one
   fix; a cluster whose fix is not obvious from the family text carries its own `→` change line. Of the 161
   threshold clusters, **159 are in families and 2 are in the appendix** (same skeleton, different statements:
   removable only by a kit, not filed); 0 residual. Families also name 17 smaller clusters.
6. **Small dups:** every remaining exact / alpha cluster of `clusters-all.tsv` (144 clusters) is filed in one
   draft per program (DUP-40..49, `tools/gen_small.py`): an exact cluster gets a keep / replace line (keep the
   lowest layer: lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path); an alpha
   cluster whose copies differ only by namespace qualification is treated the same way; any other alpha cluster
   is a renamed twin and gets "one decl parametric in <the differing tokens>" (deleting one would lose a statement).
7. **Partition of all 447 clusters** (`tools/partition.py`): 176 in a family's cluster list, 47 named inside a
   family's copy text (ids checked by `check_extras.py` against the cluster members), 144 in the small-dup
   drafts, 2 in the appendix (not filed), 78 sub-threshold fuzzy near-copies (not filed; `data/clusters-all.tsv`).
8. **Name searches for the patterns the token passes cannot see:** `mkSplTokAcct` and the other Abi fixture
   builders (short-name pass, DUP-16), dispatch "route" helpers (DUP-15), Audit-side PDA predicates (4, in DUP-07),
   byte-patch lemmas (grep for `patch` in theorem / def names: 0 hits besides `dispatch` and the Abi
   `patchFieldList` builder; the memory-patch lemmas are the byte-congruence families DUP-22 / DUP-26 → L-BYTES).
9. Program-source families are marked **ELF change**: under the upgrade rule they land with the next planned
   redeploy (new program ids), never alone. Where a "same body" claim swaps an ELF-reachable helper, the bodies
   were diffed and the draft says identical / different error code / different accept set.
10. "Identical lines in the non-largest copies" is an upper bound on what a family removes (for fuzzy clusters
   the copies share a skeleton, so the real saving needs the named kit); it is evidence, not a target.

## Summary of drafts

| draft | cluster family | script clusters | decl copies | identical lines in the non-largest copies | ELF change |
|---|---|---|---|---|---|
| DUP-01 | Core: old hand-written Op 10 / 11 / 23 handlers kept as proof bridge targets (dead in the ELF) | 3 | 6 | 91 | no |
| DUP-02 | Core: resolved-market dust / orphan sweep exists in 4 copies | 2 | 4 | 66 | yes |
| DUP-03 | Core: per-market leg lookup written 5 times; Ops 13 / 17 search the legs twice | 2 | 4 | 77 | yes |
| DUP-04 | Withdraw / request compute written twice (Scalar spec + SolanaM run + rfl bridge) in Core, Vault and Insurance | 1 | 2 | 7 | yes |
| DUP-05 | Core: single-side leg close math in 3 places (Op 12 kernel, Op 13 DSL compute, dead Op 12 plan) | 0 | 0 | 0 | yes |
| DUP-06 | Companion programs re-implement 6 lean-svm helpers in 4-5 copies each (clock, non-dup, saturating add, zero-fill, burn, token-program check) | 2 | 6 | 24 | yes |
| DUP-07 | PDA seed writers ×7 and PDA re-derivation checks ×3 across 5 programs | 1 | 3 | 16 | yes |
| DUP-08 | Small numeric / key helpers duplicated between Core, Vault, Matcher and OracleAmm | 0 | 0 | 0 | yes |
| DUP-09 | Allowed-market list loops: copy / membership written twice (Matcher, Vault) plus a subset check | 0 | 0 | 0 | yes |
| DUP-10 | Governance ↔ Incentives: drain-close and dest-resolution helpers copied (Incentives imports Governance) | 0 | 0 | 0 | yes |
| DUP-11 | Insurance: two hand CPI builders and two System CPI builders with the same skeleton | 1 | 2 | 22 | yes |
| DUP-12 | Typed account declarations and runners duplicated in Core | 1 | 3 | 12 | yes |
| DUP-13 | Program bodies restated as proof-side mirrors (Oracles crank ×2, OracleAmm init) | 3 | 7 | 251 | no |
| DUP-14 | Core small dups: duplicate specs, a re-implemented Scalar.add, dead restatements, runtime-dead checks | 0 | 0 | 0 | yes |
| DUP-15 | Core proofs: the dispatch → route lemma proved twice and re-exported by 4 wrappers | 0 | 0 | 0 | no |
| DUP-16 | Abi fixture builders: mkSplTokAcct ×5, Core / Vault fixture accounts ×2, private runEntry ×4 | 0 | 0 | 0 | no |
| DUP-20 | Vault exit proofs: Witness248 / WitnessOpen / ExitFwdNV re-prove VaultExitFwd and PromiseVaultPayFwd | 26 | 59 | 1058 | no |
| DUP-21 | Core vault-bucket proofs: insurance / buffer / reward / collateral arms proved one by one | 15 | 40 | 464 | no |
| DUP-22 | Core DSL-spec Verify bridges re-prove SDK-level lemmas per op (b524fb4 wave) | 4 | 9 | 120 | no |
| DUP-23 | Liquidation proofs: mode 0 / mode 1 forward chains and their Aux twins | 8 | 19 | 783 | no |
| DUP-24 | Core misc proof twins (Proofs ↔ Verify) | 16 | 37 | 565 | no |
| DUP-25 | SIMD-0460 safety wrappers (b909050): one-line instances and three copies of one skeleton | 4 | 18 | 85 | no |
| DUP-26 | Oracles: Adapter and EWMA proofs are renamed copies of each other | 10 | 22 | 480 | no |
| DUP-27 | Insurance proofs: per-op copies of chain, slot-read, frame and System-CPI lemmas | 10 | 24 | 475 | no |
| DUP-28 | Incentives proofs: list / parse helpers in 3 files and per-op step twins | 13 | 29 | 723 | no |
| DUP-29 | Governance proofs: lock / unlock and init / create step-fact twins | 5 | 10 | 559 | no |
| DUP-30 | Matchers proofs: FootKit tactics copied into Verify, and op twins | 17 | 43 | 709 | no |
| DUP-31 | Six-program companion steps: the same CoreRely / footprint lemma per op | 8 | 36 | 254 | no |
| DUP-32 | Pyth / feed vocabulary in 4 places (Oracles Audit, Vault CrossAudit, Verify, Matchers Impl) next to lean-svm DslFeeds | 3 | 7 | 83 | no |
| DUP-33 | AuditChecker copies lean-svm Svm/Checker helpers | 13 | 26 | 96 | no |
| DUP-34 | Reward / Cash SPL proofs re-prove lean-svm SPL lemmas | 8 | 16 | 467 | no |

Family totals: 31 drafts (16 program-source / Abi DUP-01..16, 15 proof-side DUP-20..34), 176 listed clusters (+ 47 named in copy text), 432 distinct
decl copies, 7,487 stripped lines identical to a largest copy. Small-dup totals: 10 drafts (DUP-40..49),
144 clusters, 1,073 duplicated lines. Family sums are upper bounds and depend on the grouping; single-cluster figures are in `data/clusters.tsv`.

| draft | scope | clusters | duplicated lines |
|---|---|---|---|
| DUP-40 | Core | 25 | 179 |
| DUP-41 | Vault | 13 | 116 |
| DUP-42 | Insurance | 8 | 62 |
| DUP-43 | Reward | 3 | 21 |
| DUP-44 | Governance | 4 | 22 |
| DUP-45 | Incentives | 4 | 26 |
| DUP-46 | Oracles | 23 | 196 |
| DUP-47 | Matchers | 18 | 118 |
| DUP-48 | Verify (cross-program) | 33 | 255 |
| DUP-49 | cross-program | 13 | 78 |

## #264 rows → drafts (so #264 can be closed as superseded)

| #264 row (review) | measured item | status at a3360a7 | draft |
|---|---|---|---|
| 1088277..b524fb4 (REVIEW-b524fb4 §5) | (i) exact twins `writeU64_mem_byte` / `readU64_mem_byte` / `readU64_congr` / `findLegIdx*_run_iff` / `matchLegAt*_run_iff` / `scalar_bind_ok` / `cond_eval_ok` / `req_ok` / `check_run_iff` | all present (Verify/ClearDeadLegDslSpec.lean, InitDexDslSpec.lean, ClaimResolvedDslSpec.lean, AbstractSimpleSpecs.lean, TypedOracleAdapterSpecs.lean) | DUP-22, DUP-03 |
| same | (ii) SDK run lemmas `freshSpec` / `dexSpec` / `progSpec_check_ok`, `optArg*_run_ok`, `getClockSlot_ok`, `checkedAddScalar_ok` | present (159 + 23 + 90 + 18 L) | DUP-22 + L-RUNKIT, DUP-14 |
| same | (iii) `claimPayout_*` hand NEv peel (308 + 216 L) | present | DUP-22 |
| same | (iv) `initDex*` / `createMarket*` / Op 13 ctx / fwd feeding the old TypedWorld chain | present (`initDexCheck_spec` Verify/InitDexDslSpec.lean:299, `initDexWrite_spec` :710, `createMarketValidate_spec` Verify/CreateMarketDslSpec.lean:207, `createMarketInit_spec` :456, `clearDeadLegClose_ctx` Verify/ClearDeadLegDslSpec.lean:484, `clearDeadLegClose_fwd` Verify/ClearDeadLegFwdSpec.lean:26) | DUP-22 (retire once C13 / Verify read the DSL models, lean-svm#128 #6) |
| same | code: `adminDexSpec`, `checkedAddScalar`, slot-parametric leg lookup, search once, Op 2 one NEv, zero-fill, Op 17 distinct pairs, Op 16 sweep for Op 17, `closeSingleLegSide` → `clearCloseCompute`; dead `checkFundingCfg` / `checkSysProg` / `checkAllLegsFlatLoop` | all present | DUP-14, DUP-03, N-CORE Op 2, DUP-02, DUP-05, N-CORE dead code |
| e2f19ca..4289bb8 (REVIEW-4289bb8 §5) | sweep ×4; dead `checkAllLegsFlatLoop` + its Verify specs; `InitPortfolioAccs` / `ResolveMarketAccs` Verify-only; Verify re-proves `handle*_spec` from scratch | present | DUP-02, N-CORE, DUP-12, DUP-22 |
| b909050 (REVIEW-b909050 Q5) | L2 wrappers, 12 `_wf` / `_read_bounded`, 9 `EvReadSafeBundle`, `vault_op3 ≡ op9`, `strictSize*` skeleton | present | DUP-25 |
| e9019d9 (REVIEW-e9019d9 §7) | unused callee contract (MatcherCalleeContract.lean 943 raw); feed vocabulary ×3; `op2_dispatch` prefix; `legOk` | present | DUP-30, DUP-32, L-FEEDS |
| 4f4f8ea..47ccb3a (REVIEW-47ccb3a §4) | W1–W3 as instances; Op 9 on Op 3's kit; Insurance frame kits → generic commit frame; CrossAudit restates Core math; `VaultExitCall` / `WdPre` shared premise blocks | present (VaultWitness248 1,806 / Matured 1,184 / Open 1,523 raw; 7 Insurance frame files 5,100 raw) | DUP-20, DUP-27 + L-FRAME, DUP-32 |
| 7cfca10..e48f1b4 (REVIEW-e48f1b4 §6) | byte-congruence twins; slot-0 post / frame twins; `readPythV2` = `decodePythV2`; Op 1 on `invokeBoundSigned` | present | DUP-26 + L-BYTES, DUP-32, N-ORACLES + L-BOUNDCPI |
| 02408ac..a989425 (REVIEW-a989425 §5) | old Op 23 text (225 L), its bridges; `dexBucketLedger` vs `dexBucketSum`; `tradeWithMatcherEntry` + `_eq` (#13); `externalMatcherSpec` | present (old text now Core/TradeAndLiqOps.lean:265-538) | DUP-01, DUP-14, N-CORE Op 23 |
| 8745a04..9164c2e (REVIEW-9164c2e §7) | `marketTransfers_*` ×3; hand read peels ×2; dead PCDF / ACS helpers; shared vault read prefix; one runner; dead `dest ≠ vault` | present | DUP-21, DUP-12, DUP-14 |
| #264 ask 2 | delete hand-written handlers kept only as bridge targets (Ops 10 / 11 / 12 / 23 old text, `checkAllLegsFlatLoop`, `checkFundingCfg`, `checkSysProg`) | present: 310 + 51 L dead, plus 127 L dead Op 12 plan specs (kept for #30) | DUP-01, N-CORE |
| #264 ask 3 | move generic kits to lean-svm (frames, run lemmas, SPL commit, feed decoding) | open | L-FRAME, L-RUNKIT, DUP-34, L-FEEDS |

The #200 gate in #264 (no Verify file deleted while a row it backs is `lost` / `partial` without an
equal-or-stronger Audit promise) applies to every proof-side draft below; each draft deletes only copies whose
statement survives in the named home.

## Drafts (repo aeyakovenko/percolator-lean, label `dup`)

Issue title = `[dup] ` + the heading text (without the id). Each draft: copies (cluster id from `data/clusters.tsv`), the single home, the concrete replacement, what is deleted,
dependencies and the review row it supersedes.

### DUP-01 Core: old hand-written Op 10 / 11 / 23 handlers kept as proof bridge targets (dead in the ELF)

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: none (proof / Verify / Audit only, or program decls unreachable from `dispatch`)
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F56` (fuzzy, 39 dup lines): `tradeWithMatcherBody` Core/Impl/TradeMatcherDsl.lean:263-332 (70 L, 39 identical); `handleTradeWithMatcher` Core/TradeAndLiqOps.lean:455-538 (74 L, largest)
  - `F72` (fuzzy, 32 dup lines): `prepOffersLoopDsl` Core/Impl/TradeMatcherDsl.lean:167-220 (54 L, 32 identical); `prepMatcherOffersLoop` Core/TradeAndLiqOps.lean:333-397 (60 L, largest)
  - `F115` (fuzzy, 20 dup lines): `settleOffersLoopDsl` Core/Impl/TradeMatcherDsl.lean:224-259 (36 L, 20 identical); `settleMatcherOffersLoop` Core/TradeAndLiqOps.lean:400-441 (42 L, largest)
  - `TradeAndLiqOps.handleRefreshLeg` Core/TradeAndLiqOps.lean:77-121 (34 L) vs live `Impl.handleRefreshLegDsl` Core/Impl/TradeDsl.lean:155-161
  - `TradeAndLiqOps.handleTrade` Core/TradeAndLiqOps.lean:125-179 (52 L) vs live `Impl.handleTradeDsl` Core/Impl/TradeDsl.lean:233-237
  - `validateMatcherHeader` :265-269 (5) = `Impl.validateMatcherHeaderDsl` Core/Impl/TradeMatcherDsl.lean:110-114 (exact, script E73); `validateMatcherLeg` :277-287 (11) ≅ `validateMatcherLegDsl` :117-122; `checkDistinctMarketIdLoop` :313-327 (15) ≅ `checkDistinctMarketIdDsl` :141-155 (fuzzy F191, 10 identical); `cpiCallMatcher` :294-310 (17) ≅ `invokeMatcher1Dsl` / `invokeMatcher3Dsl` :125-138
  - dead-code proof (script `opscan.py --dead`, roots = `Core.dispatch`): all 9 decls above are unreachable from `dispatch`; total 310 non-blank lines; proof references (grep -lw): handleRefreshLeg 6 files, handleTrade 8, handleTradeWithMatcher 3, prepMatcherOffersLoop 4, settleMatcherOffersLoop 5
- **Single home:** the DSL text that ships: `Core/Impl/TradeDsl.lean` (Ops 10 / 11) and `Core/Impl/TradeMatcherDsl.lean` (Op 23)
- **Change:** Op 23: the a989425 bridges already prove the Dsl body equal to the old defs (dsl-port.tsv Op 23 row), so repoint their users and delete; Ops 10 / 11: restate the old-handler theorems over `handleRefreshLegDsl` / `handleTradeDsl` (same kernels underneath), then delete the old text
- **Delete:** Core/TradeAndLiqOps.lean:77-179 and :265-538 (310 L) + the old-handler Verify specs that only feed the bridges
- **Supersedes #264 row / review item:** #264 item 2 ("delete hand-written handlers kept only as bridge targets"); REVIEW-a989425 §5 (−225 ProgImpl)

### DUP-02 Core: resolved-market dust / orphan sweep exists in 4 copies

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone (only for the Op 17 step)
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `E3` (exact, 33 dup lines): `resolvedDustSweep` Core/Audit/WindDown.lean:79-111 (33 L, largest); `resolveDustSweepPure` Verify/AbstractSimpleSpecs.lean:1069-1101 (33 L, 32 identical)
  - `F67` (fuzzy, 34 dup lines): `sweep_dust_pair_spec` Core/Proofs/WindDown.lean:232-297 (66 L, largest); `sweep_dust_spec` Verify/PromiseCoreWaveHandlersTrade.lean:943-996 (54 L, 34 identical)
  - program: `Kernels.sweepResolvedDust` Core/Kernels.lean:120-159 (40 L, Op 17 tail, TradeAndLiqOps.lean:257)
  - program: the sweep arm inside `Impl.resolveMarketHandler.compute` Core/Impl/SimpleOpsDsl.lean:97-155 (Op 16, branch-free Scalar)
- **Single home:** one pure `resolvedDustSweep` in Core/Impl (Scalar-liftable), used by both Op 16 (`resolveMarketHandler`) and Op 17 (`claimPayoutHandler`); Audit `Core/Audit/WindDown.lean:79` becomes an `abbrev` of it (or Audit keeps it and Impl imports Audit vocabulary per #32)
- **Change:** Op 17: add the sweep to `claimPayoutHandler.compute` (it already reads dex + mkt, NEv 3 targets) and drop the hand call at TradeAndLiqOps.lean:257; Verify `resolveDustSweepPure` (exact copy of the Audit def) → use the Audit def
- **Delete:** `Kernels.sweepResolvedDust` (40), `AbstractSimpleSpecs.resolveDustSweepPure` Verify/AbstractSimpleSpecs.lean:1069-1101 (33), `sweep_dust_spec` Verify/PromiseCoreWaveHandlersTrade.lean:943-996 once Op 17 refines the Audit def
- **Supersedes #264 row / review item:** REVIEW-4289bb8 §5 ("sweep exists 4×", ~−70); REVIEW-b524fb4 §5 (reuse the Op 16 compute for Op 17)

### DUP-03 Core: per-market leg lookup written 5 times; Ops 13 / 17 search the legs twice

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F29` (fuzzy, 68 dup lines): `findLegIdx3_run_iff` Verify/ClaimResolvedDslSpec.lean:239-341 (103 L, largest); `findLegIdx2_run_iff` Verify/ClearDeadLegDslSpec.lean:59-161 (103 L, 68 identical)
  - `A26` (alpha, 19 dup lines): `matchLegAt_run_iff` Verify/ClaimResolvedDslSpec.lean:219-237 (19 L, largest); `matchLegAt2_run_iff` Verify/ClearDeadLegDslSpec.lean:37-55 (19 L, 9 identical)
  - program: `Kernels.findLegLoop` Core/Kernels.lean:170-192 (23 L); `Impl.matchLegAt` / `findLegIdx3` Core/Impl/AdminOpsDsl.lean:106-119; `Impl.matchLegAt2` / `findLegIdx2` :170-183 (twins, alpha A110); `Impl.matchLegMarket` over `pflLegsTable` Core/Impl/TradeDsl.lean:35-44 (the slot-generic one)
  - double search: Op 13 `findLegLoop` TradeAndLiqOps.lean:207 then `findLegIdx2` inside `clearDeadLegCloseHandler`; Op 17 `findLegIdx3` inside `claimPayoutHandler` then `findLegLoop` TradeAndLiqOps.lean:255
  - proof: `leg_ptr_eq` Verify/ClaimResolvedDslSpec.lean:206-209 / `leg_ptr_eq2` Verify/ClearDeadLegDslSpec.lean:29-35
- **Single home:** `Impl.matchLegMarket (pflLegsTable slot)` (TradeDsl.lean:39) with one `findLegIdx (slot : ι)` and one `findLegIdx_run_iff` (slot-parametric)
- **Change:** replace `matchLegAt` / `matchLegAt2` / `findLegIdx2` / `findLegIdx3` by `findLegIdx (pfl := 2)` / `(pfl := 1)`; pass the found `slotIdx` out of the DSL stage (#37 stage output) instead of calling `findLegLoop` again in Ops 13 / 17
- **Delete:** AdminOpsDsl.lean:106-119, :170-183; one of the two 103-line `run_iff` proofs and both `matchLegAt*_run_iff`
- **Depends on:** lean-svm#128 #37 (stage output, on main, unpinned) for the "search once" half; the dedup half is portable now
- **Supersedes #264 row / review item:** REVIEW-b524fb4 §5 (i) 133 L and Code bullet ("one slot-parametric leg lookup", "pass slotIdx")

### DUP-04 Withdraw / request compute written twice (Scalar spec + SolanaM run + rfl bridge) in Core, Vault and Insurance

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `A25` (alpha, 19 dup lines): `withdrawComputeSpec` PercolatorVault.lean:1436-1454 (19 L, largest); `withdrawComputeRun` PercolatorVault.lean:1456-1474 (19 L, 7 identical)
  - Core: `withdrawComputeSpec` Core/Impl/Withdraw.lean:88-95 (8) + `withdrawComputeRun` :98-105 (8) + `withdrawCompute` :107-109 (alpha A99)
  - Insurance: `withdrawComputeSpec` InsuranceModule.lean:694-714 (21) + `withdrawComputeRun` :716-737 (22) + `withdrawCompute_run_eq` :739-757 (19)
  - Vault request: `requestComputeSpec` PercolatorVault.lean:1802-1811 + `requestComputeRun` :1813-1820 + `requestCompute_run_eq` :1822-1832
  - Insurance `Query.specialize` twins: `navQuote` InsuranceModule.lean:942-948 (Query) vs `requestNav` :951-956 (SolanaM, compiled instead via `specialize … rfl` at :989); `quote`'s pool check (:962-966) specialised to `checkInsPool` :232-235
- **Single home:** the `Scalar` / `Query` declaration only (`*ComputeSpec`, `navQuote`)
- **Change:** once the declared compute compiles as-is, delete every `*Run` twin, its `_run_eq`, and the `Query.specialize` substitutions; the handlers use `compute := *ComputeSpec`
- **Delete:** the 4 `*Run` defs (8 + 22 + 19 + 8 L) + 3 `_run_eq` proofs (19 + 4 + 11 L) + 2 `specialize` hand bodies (`requestNav` 6, `checkInsPool` 4): 101 non-blank lines of program source
- **Depends on:** lean-svm#128 #16 (compute written once; open: only a regression witness at our last grading)
- **Supersedes #264 row / review item:** REVIEW-68dc15a (#16), REVIEW-74c779d

### DUP-05 Core: single-side leg close math in 3 places (Op 12 kernel, Op 13 DSL compute, dead Op 12 plan)

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `Kernels.closeSingleLegSide` Core/Kernels.lean:495-513 (19 L, Op 12 + Op 13 settle path)
  - `Impl.clearCloseCompute` Core/Impl/AdminOpsDsl.lean:188-203 (16 L, Op 13 close stage)
  - `Impl.closeSideWindDownScalar` Core/Impl/LiquidateDsl.lean:133-140 (8 L, dead: unreachable from `dispatch`)
- **Single home:** `Impl.clearCloseCompute` (Scalar, already proved in ClearDeadLegDslSpec)
- **Change:** port Op 12's close to call `clearCloseCompute` (as a Scalar stage of the Op 12 tail, or via `Scalar.run` inside the kernel) and delete the kernel copy
- **Delete:** Kernels.lean:495-513, LiquidateDsl.lean:133-140 and the kernel's Verify specs
- **Depends on:** none for the dead copy; Op 12 porting is NOT-ON-DSL Core Op 12 (#1 / #4 / #30)
- **Supersedes #264 row / review item:** REVIEW-b524fb4 §5 ("port Op 12's closeSingleLegSide to clearCloseCompute")

### DUP-06 Companion programs re-implement 6 lean-svm helpers in 4-5 copies each (clock, non-dup, saturating add, zero-fill, burn, token-program check)

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `E34` (exact, 10 dup lines): `getClockSlot` Core/Kernels.lean:89-93 (5 L, largest); `getClockSlot` InsuranceModule.lean:222-226 (5 L, 5 identical); `getSlot` RewardModule.lean:418-422 (5 L, 4 identical)
  - `F146` (fuzzy, 15 dup lines): `tokenBurnSigned` RewardModule.lean:547-565 (19 L, largest); `tokenBurn` SVM:LeanSVM/CPI.lean:165-185 (17 L, 13 identical); `tokenInitializeAccount3` SVM:LeanSVM/CPI.lean:361-376 (15 L, 2 identical)
  - clock (bodies diffed): `Kernels.getClockSlot` Core/Kernels.lean:89-93 = `InsuranceModule.getClockSlot` InsuranceModule.lean:222-226 = `RewardModule.getSlot` RewardModule.lean:418-422 (identical, exact E34); `PercolatorVault.getClockSlot` PercolatorVault.lean:611-615 differs only in the error returned when `sol_get_clock_sysvar` fails (`rc` instead of `Err.invalidAccountData`); `LeanSVM.getClockSlot` svm:LeanSVM/Input.lean:845-849 differs in that error too (`Err.unsupportedSysvar`) and calls `getClock` — same accept set, different failure code
  - non-dup (diffed): `requireNonDup` RewardModule.lean:403-404 and InsuranceModule.lean:219-220 are `AccountView.requireNonDup acc PErr.aliasedAccounts`; PercolatorVault.lean:629-630 inlines the same body (`rawLoadU8 acc == ABI.nonDupMarker`, `PErr.aliasedAccounts`) — identical to svm:LeanSVM/Input.lean:92-93 called with that error; Gov / Incentives already call the lean-svm one
  - saturating add (diffed): `satAdd64` RewardModule.lean:464 (`r < a` test), InsuranceModule.lean:484 (`a > MAX - b`), PercolatorVault.lean:875 and `ammSatAdd64` OracleAmmMatcher.lean:76 (`a <= MAX - b`, identical to each other) vs `satAdd64` svm:LeanSVM/Verify/TypedMath.lean:47 (`sum >= a`): four spellings of the same function (saturating u64 add), so the swap keeps every result
  - zero-fill: `Kernels.zeroWordsLoop` Core/Kernels.lean:96-111 (16) ≅ `LeanSVM.CPI.zeroWords` svm:LeanSVM/CPI.lean:427-441 (fuzzy F172, 12 identical)
  - burn: `RewardModule.tokenBurnSigned` RewardModule.lean:547-565 (19) ≅ `LeanSVM.CPI.tokenBurn` svm:LeanSVM/CPI.lean:165-185 + a signer group (fuzzy F146)
  - token program (diffed): `Kernels.checkTokenProg` Core/Kernels.lean:58-59 = `PercolatorVault.checkSplTokenProg` PercolatorVault.lean:618-619 (both `Token2022.checkTokenOr2022ProgWithErr tokProg PErr.invalidTokenProg`); NOT the same as `LeanSVM.CPI.checkTokenProg` svm:LeanSVM/CPI.lean:402 (classic SPL only: a different accept set)
- **Single home:** `AccountView.requireNonDup` (lean-svm, called with `PErr.aliasedAccounts`), `TypedMath.satAdd64` (lean-svm), `CPI.zeroWords` (lean-svm), a signed `CPI.tokenBurnSigned` (lean-svm, L-MINTBURN); `getClockSlot` and `checkTokenProg` get ONE Percolator copy in `Percolator/Layout.lean` (Kernels body), because the lean-svm ones differ (error code / classic-only)
- **Change:** delete the local copies and call the home names (Reward `getSlot` → `Layout.getClockSlot`; Vault picks up `Err.invalidAccountData` on clock failure, a failure-code change only); for the burn, add `tokenBurnSigned` next to `tokenMintToSigned` in svm:LeanSVM/CPI.lean (L-MINTBURN)
- **Delete:** 72 non-blank program lines (sum of the listed non-home copies: 3 clock reads, 3 non-dup wrappers, 4 saturating adds, `zeroWordsLoop`, `tokenBurnSigned`, `checkSplTokenProg`)
- **Depends on:** lean-svm: `tokenBurnSigned` only (L-MINTBURN); the rest exists at the pin

### DUP-07 PDA seed writers ×7 and PDA re-derivation checks ×3 across 5 programs

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `A16` (alpha, 22 dup lines): `writeOracPdaSeeds` OracleAdapter.lean:519-529 (11 L, largest); `writePvPdaSeeds` PercolatorVault.lean:599-609 (11 L, 8 identical); `writeRewPdaSeeds` RewardModule.lean:406-416 (11 L, 8 identical)
  - seed writers: `writeEwoPdaSeeds` EwmaOracle.lean:198-210 (13); Insurance `writeInsPoolPdaSeeds` InsuranceModule.lean:249-261, `…Seeds5` :266-278, `…SeedsD` :283-288; Gov `derivePda` GovernanceModule.lean:87-100 (seed table for `tryFindProgramAddress`, used by Incentives too)
  - verify-by-rederive: `verifyEwoPda` EwmaOracle.lean:174-195 (22) ≅ `verifyRewAuthPda` RewardModule.lean:525-544 (20) (fuzzy F153, 14 identical); `verifyOracleAdapterPda` OracleAmmMatcher.lean:542-566 (23)
  - proof side: `verifyEwoPda_act` / `verifyRewAuthPda_act` / `verify_parts` (clusters A10, F41, listed under DUP-31)
  - Audit side, 4 PDA predicates with no shared vocabulary: `vaultPdaScoped` Core/Audit/Ledger.lean:39, `isCanonicalIncPda` Incentives/Audit/Incentives.lean:51, `expectedRewAuthPda` Reward/Audit/RewardInitBid.lean:25, `NoEscrowPdaCollision` Governance/Audit/Governance.lean:36 → each becomes `spec.addr x` of the program's `PdaSpecN` (L-PDA)
- **Single home:** lean-svm `DslPdaAndDelta.PdaSpec` / `requirePdaEq` (#19, pinned) extended to a seed list (L-PDA)
- **Change:** each program declares one `PdaSpec` per PDA (tag + seeds + bump field) and calls `requirePdaEq` (verify) or `PdaSpec.signerGroup` (sign); delete the 7 writers and 3 verifiers; the `_act` lemmas collapse into `requirePdaEq_ok_iff`
- **Delete:** 161 program lines (7 seed writers 78, 3 verifiers 65, Gov `derivePda` / `checkPdaKey` 18) + 87 Verify lines (`verifyEwoPda_act`, `verifyRewAuthPda_act`, `verify_parts`)
- **Depends on:** L-PDA (lean-svm#128 #19 gap: multi-seed `PdaSpec`, Query form)

### DUP-08 Small numeric / key helpers duplicated between Core, Vault, Matcher and OracleAmm

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `pvPubkeyIsZero` PercolatorVault.lean:570-575 = `ammPubkeyIsZero` OracleAmmMatcher.lean:763-768 (exact E58, `w0 == 0 && …`); `Kernels.pubkeyIsZero` Core/Kernels.lean:49-54 computes the same Bool as `(w0 ||| w1 ||| w2 ||| w3) == 0` (diffed by eye)
  - `mulHi64` Core/Kernels.lean:216-222 vs `Matcher.mulHi64` Matcher.lean:244-255 (proved equal by `rfl` at Verify/TypedCompanionFixes.lean:35)
  - `adlDustMargin` Core/Kernels.lean:269-271 = `pvAdlDustMargin` PercolatorVault.lean:638-640 (exact E96)
  - `divU128By64` / `divU128By64Ceil` OracleAdapter.lean:319-334 mirrored as `divU128By64Pure` / `divU128By64CeilPure` Matchers/Impl/Common.lean:305-316
- **Single home:** `Percolator/Layout.lean` (imported by every program) for `pubkeyIsZero` / `adlDustMargin`; lean-svm `DslArith` for `mulHi64` / `divU128By64*` (L-U128)
- **Change:** keep one definition each, delete the prefixed copies (`pv*`, `amm*`, `Matcher.mulHi64`) and the `rfl` bridge
- **Depends on:** L-U128 for the u128 helpers; the rest is portable now

### DUP-09 Allowed-market list loops: copy / membership written twice (Matcher, Vault) plus a subset check

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - (clusters F73: every copy already counted in an earlier cluster; each decl is counted once)
  - copy: `copyAllowedMarketsLoop` Matcher.lean:142-156 (15) = `copyPvMarketsLoop` PercolatorVault.lean:455-469 (15) (exact E18)
  - membership: `checkMarketAllowedLoop` Matcher.lean:158-172 (15) ≅ `checkPvMarketAllowedLoop` PercolatorVault.lean:471-485 (15) (alpha A35)
  - subset: `checkSubsetMarketsLoop` PercolatorVault.lean:487-500 (14); OracleAmm `checkNoDupMarketLoop` OracleAmmMatcher.lean:630-640 (fuzzy F73 groups the four copy / membership loops)
- **Single home:** one `MarketIdTable` (DslLoop `SlotTable` over a u64 array field) with `copyFromIx`, `contains`, `subsetOf`, `noDup` (L-IDTABLE)
- **Change:** Matcher Ops 0 / 2, Vault Ops 0 / 1 / 4 call the table ops; delete the four loops
- **Depends on:** L-IDTABLE (lean-svm#128 #1 extension)

### DUP-10 Governance ↔ Incentives: drain-close and dest-resolution helpers copied (Incentives imports Governance)

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `drainClosedAccount` GovernanceModule.lean:74-82 ≅ IncentivesModule.lean:227-235 (alpha A84: same body, error `GErr.aliased` vs `IErr.badParams`)
  - `resolveDrainDest` GovernanceModule.lean:64-71 = IncentivesModule.lean:217-224 (exact E41)
  - the Governance copies of both are unreachable from the Incentives dispatch (script `--dead`), so Incentives ships its own
- **Single home:** one `drainClosedAccount (err)` / `resolveDrainDest` in GovernanceModule (or the silent close primitive, L-CLOSE)
- **Change:** add an `err` parameter to the Governance helper; Incentives calls it with `IErr.badParams` (keeps its codes); delete the Incentives copies
- **Depends on:** none (portable now); L-CLOSE replaces both later

### DUP-11 Insurance: two hand CPI builders and two System CPI builders with the same skeleton

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F103` (fuzzy, 22 dup lines): `cpiDepositInsurance` InsuranceModule.lean:336-367 (32 L, 22 identical); `cpiWithdrawInsurance` InsuranceModule.lean:372-407 (36 L, largest)
  - `cpiDepositInsurance` InsuranceModule.lean:336-367 (32) ≅ `cpiWithdrawInsurance` :372-407 (36) (fuzzy F103, 22 identical)
  - `systemAllocateInsPoolSigned` InsuranceModule.lean:292-310 (19) ≅ `systemAssignInsPoolSigned` :314-332 (19) (fuzzy F171) — and lean-svm already has `CPI.systemAllocateSigned` / `systemAssignSigned` svm:LeanSVM/CPI.lean:323-360 and `Token2022.systemAllocateWithSeeds` / `systemAssignWithSeeds` svm:LeanSVM/Token2022.lean:224-255 (used by Gov `allocTail`)
  - Vault: `cpiInitPvPortfolio` PercolatorVault.lean:964-981 ≅ `cpiVaultAmmExit` :2000-2017 (fuzzy F184)
- **Single home:** lean-svm `BoundCpiSpec` (#26) for the Core CPIs; `Token2022.systemAllocateWithSeeds` / `systemAssignWithSeeds` for the pool account
- **Change:** declare `coreAmountCpi (op : UInt8)` once as a `BoundCpiSpec` (7 metas + `[op, amount]`) and use it for Ops 8 / 9 / 24 / 25 calls; call the lean-svm System helpers with the 4- / 5-seed group
- **Depends on:** L-BOUNDCPI (stored-key target), L-PDA (seed groups)

### DUP-12 Typed account declarations and runners duplicated in Core

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `E21` (exact, 14 dup lines): `RefreshLegAccs` TypedAccounts.lean:121-127 (7 L, largest); `ClearDeadLegPrefixAccs` TypedAccounts.lean:158-164 (7 L, 6 identical); `ClaimResolvedAccs` TypedAccounts.lean:179-185 (7 L, 6 identical)
  - `DepositInsuranceAccs` TypedAccounts.lean:97-106 = `DepositBufferAccs` :227-236 (exact E36)
  - `InitPortfolioAccs` TypedAccounts.lean:64-68 and `Lifecycle.InitPortfolioAccs` :273-276; `ResolveMarketAccs` :172-176 and `Lifecycle.ResolveMarketAccs` :278-280 (Ops 5 / 16 now use `unpack3` / `unpack2`, REVIEW-4289bb8 §5: Verify-only)
  - `runVault7` Core/VaultOps.lean:35-41 ≅ `runReward7` :43-49 (alpha A109; only the slot order differs) + Verify `rewardSlotFin` / `rewardIndex` Verify/AbstractVaultSpecsCollateral.lean:18-27
- **Single home:** one `svm_accounts` per shape; one runner `runVault7 (order : Fin 7 → VaultSlot)`
- **Change:** alias the duplicates (`abbrev DepositBufferAccs := DepositInsuranceAccs`), delete the unused Lifecycle twins, merge the two runners with a slot map
- **Supersedes #264 row / review item:** REVIEW-9164c2e §7 (one runner, −7 Impl, ~−12 Verify); REVIEW-4289bb8 §5

### DUP-13 Program bodies restated as proof-side mirrors (Oracles crank ×2, OracleAmm init)

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: none (proof / Verify / Audit only, or program decls unreachable from `dispatch`)
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F15` (fuzzy, 105 dup lines): `handleCrank` OracleAdapter.lean:752-859 (93 L, largest); `crankCorePost` Oracles/Proofs/OracleAdapterCrank.lean:176-243 (68 L, 58 identical); `crankCorePost_eq_seq` Oracles/Proofs/OracleAdapterCrankPost.lean:570-641 (72 L, 47 identical)
  - `F25` (fuzzy, 75 dup lines): `handleCrank` EwmaOracle.lean:388-493 (98 L, largest); `ewoCrankPost` Oracles/Proofs/EwmaOracleCrank.lean:408-486 (79 L, 75 identical)
  - `F27` (fuzzy, 71 dup lines): `aInitFastPre` Matchers/Proofs/OracleAmmMatcherNVKit.lean:201-274 (74 L, 71 identical); `handleInitOracleAmm` OracleAmmMatcher.lean:791-871 (75 L, largest)
- **Single home:** the program decl itself (`OracleAdapter.handleCrank`, `EwmaOracle.handleCrank`, `OracleAmmMatcher.handleInitOracleAmm`)
- **Change:** state the post / frame lemmas about the program decl (unfold to the shared prefix) instead of a re-typed `crankCorePost` / `ewoCrankPost` / `aInitFastPre` copy plus an `_eq_seq` bridge
- **Delete:** `crankCorePost` Oracles/Proofs/OracleAdapterCrank.lean:176-243, `crankCorePost_eq_seq` Oracles/Proofs/OracleAdapterCrankPost.lean:570-641, `ewoCrankPost` Oracles/Proofs/EwmaOracleCrank.lean:408-486, `aInitFastPre` Matchers/Proofs/OracleAmmMatcherNVKit.lean:201-274

### DUP-14 Core small dups: duplicate specs, a re-implemented Scalar.add, dead restatements, runtime-dead checks

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: program text changes → new ELF → new program ids at the next redeploy (upgrade rule); land with the next planned Core / companion redeploy, not alone (only the two runtime-dead checks and the distinct pairs)
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `Impl.adminDexSpec` Core/Impl/AdminOpsDsl.lean:98-103 = `Impl.dexSpec` Core/Impl/TradeDsl.lean:27-32 (exact E59)
  - `Impl.checkedAddScalar` Core/Impl/InitOpsDsl.lean:34-37 re-implements `Scalar.add` (same checkedAdd64 lowering, REVIEW-b524fb4 §5) + its 18-line `checkedAddScalar_ok` Verify/CreateMarketDslSpec.lean:180-197
  - `Impl.dexBucketLedger` Core/Impl/TradeMatcherDsl.lean:99-107 (unreachable from `dispatch`) restates Audit `dexBucketSum` Core/Audit/TradeAndLiq.lean:26-28 (C13 converts back with +14 proof lines, REVIEW-a989425 §5); `externalMatcherSpec` :45-48 is a 4-line wrapper
  - runtime-dead `tok ≠ vault` checks behind the unpack's non-dup: Core/Impl/VaultPayoutsDsl.lean:62 and Core/Impl/Cash.lean:85; Op 17 `distinct := [(0, 1), (0, 2), (1, 2)]` Core/Impl/AdminOpsDsl.lean:140 after `unpack3` (strict parse already rejects dups)
- **Single home:** `Impl.dexSpec`, `Scalar.add`, Audit `dexBucketSum`
- **Change:** alias / delete the duplicates; drop the runtime-dead checks with the next Core redeploy
- **Delete:** AdminOpsDsl.lean:98-103, InitOpsDsl.lean:34-37 (+ its Verify lemma), TradeMatcherDsl.lean:45-48 and :99-107
- **Supersedes #264 row / review item:** REVIEW-b524fb4 §5 Code; REVIEW-a989425 §5; REVIEW-9164c2e §7 (dead dest ≠ vault)

### DUP-15 Core proofs: the dispatch → route lemma proved twice and re-exported by 4 wrappers

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: none (proof / Verify / Audit only, or program decls unreachable from `dispatch`)
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - proofs of `Core.dispatch … = route (byteArrayRead ix 0) …`: `dispatch_route` Verify/RefineWindDown.lean:19-24 (public) and the private copy `dispatch_route` Core/Proofs/SimpleOpsDsl.lean:22-28 (same 4-line proof)
  - one-line re-exports of it, same statement: `dispatch_route_op` Core/Proofs/BufferAndInsSafety.lean:39-45, `dispatch_op_eq` Core/Proofs/AdminAndOracle.lean:55-61, `dispatch_route_op` Core/Proofs/TradeAndLiqHelpers.lean:162-167; opcode-specialised `dispatch_route_op` Core/Proofs/WindDown.lean:69-76; Vault `dispatch_op_eq` Vault/Proofs/Vault.lean:67-72 (OpcodeInput form)
  - found by a name search (`route`), not by the token passes (each copy is < 60 tokens)
- **Single home:** `PromiseCoreWindDownCranksFwd.dispatch_route` (Verify/RefineWindDown.lean:19)
- **Change:** call it directly (`dispatch_route S hPos`, and `hOp ▸ dispatch_route S hPos` for the opcode form); delete the private SimpleOpsDsl copy and the 4 wrappers
- **Delete:** Core/Proofs/SimpleOpsDsl.lean:22-28, BufferAndInsSafety.lean:39-45, AdminAndOracle.lean:55-61, TradeAndLiqHelpers.lean:162-167, WindDown.lean:69-76 (35 non-blank lines)

### DUP-16 Abi fixture builders: mkSplTokAcct ×5, Core / Vault fixture accounts ×2, private runEntry ×4

- **Repo / labels:** aeyakovenko/percolator-lean · dup · ELF: none (proof / Verify / Audit only, or program decls unreachable from `dispatch`)
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `mkSplTokAcct`: Governance/Abi/Governance.lean:83-89 (7, mint fixed to `abiMintKey`), Vault/Abi/Vault.lean:338-345 (8, mint fixed to `pvMintKey`), Incentives/Abi/Incentives.lean:58-63 (6), Insurance/Abi/InsuranceCpi.lean:28-34 (7), Reward/Abi/Reward.lean:48-50 (3) (mint as an argument); all build the same 165-byte SPL account (mint @0, owner @32, amount @64, state @108 = 1) with different lamports (1 / 1,000 / 1,000,000) and byte builders (`patchFieldList`, `mkBytesAt`, list append); `mkSplMintAcct` Incentives/Abi/Incentives.lean:51-56 / Insurance/Abi/InsuranceCpi.lean:37-41
  - Core ↔ Vault fixtures: `mkDexAcct` Core/Abi/Fixtures.lean:43-46 / Vault/Abi/Vault.lean:326-336, `mkFlatPflAcct` :48-52 / :353-360, `mkOpenPflAcct` :54-61 / :362-384, `mkOpenMktAcct` :63-69 / :386-401
  - `private def runEntry` (serialize, entrypoint, commit on rc = 0): Core/Abi/Core.lean:23-26, Insurance/Abi/Insurance.lean:139-142, Insurance/Abi/InsuranceCpi.lean:129-132, Reward/Abi/Reward.lean:97-100 (differ only in the entrypoint and ix argument)
  - found by the short-name pass (`data` short-name clusters S166, S184, S268-S271, S213), not by the token passes (bodies use different byte builders)
- **Single home:** one `Percolator/AbiFixtures.lean`: `mkSplTokAcct (key mint owner : Pubkey) (amount : UInt64) (lamports := 1)`, `mkSplMintAcct`, `runEntryWith (entry : Ptr → SvmState → UInt64 × SvmState) (pid)`; Vault reuses Core/Abi/Fixtures
- **Change:** replace each local builder by the shared one (the fixed-mint variants pass their mint); keep the lamport value each NV needs as the optional argument
- **Delete:** 4 of the 5 `mkSplTokAcct`, 1 `mkSplMintAcct`, the 4 Vault fixture copies, 3 of the 4 `runEntry`

### DUP-20 Vault exit proofs: Witness248 / WitnessOpen / ExitFwdNV re-prove VaultExitFwd and PromiseVaultPayFwd

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `E0` (exact, 74 dup lines): `payEffects_of_fullSettled` Vault/Proofs/VaultExitFwd.lean:807-880 (74 L, 68 identical); `withdrawPayEffects_of_fullSettled` Vault/Proofs/VaultWitness248.lean:212-290 (79 L, largest)
  - `E6` (exact, 25 dup lines): `totalAccsBytes_le_of_bound` Vault/Proofs/VaultWitness248.lean:750-774 (25 L, largest); `totalAccsBytes_le_of_bound` Verify/PromiseVaultPayFwd.lean:9080-9104 (25 L, 25 identical)
  - `E7` (exact, 25 dup lines): `txAccSpecs_dup_dataLen` Vault/Proofs/VaultWitness248.lean:776-800 (25 L, largest); `txAccSpecs_dup_dataLen` Verify/PromiseVaultPayFwd.lean:9106-9130 (25 L, 25 identical)
  - `E12` (exact, 20 dup lines): `localContract_apply_lamports` Vault/Proofs/VaultExitFwd.lean:362-381 (20 L, largest); `localContract_apply_lamports` Vault/Proofs/VaultWitness248.lean:56-75 (20 L, 20 identical)
  - `F19` (fuzzy, 96 dup lines): `payEffects_of_partialSettled` Vault/Proofs/VaultExitFwd.lean:697-805 (109 L, 96 identical); `withdrawPayEffects_of_settled` Vault/Proofs/VaultWitness248.lean:96-210 (115 L, largest)
  - `A9` (alpha, 30 dup lines): `foAmmRead` Vault/Proofs/VaultExitFwdNV.lean:551-580 (30 L, largest); `openAmmRead` Vault/Proofs/VaultWitnessOpen.lean:268-297 (30 L, 28 identical)
  - `A19` (alpha, 21 dup lines): `foPflFields` Vault/Proofs/VaultExitFwdNV.lean:190-210 (21 L, largest); `openPflFields` Vault/Proofs/VaultWitnessOpen.lean:43-63 (21 L, 19 identical)
  - `A20` (alpha, 21 dup lines): `foFeedRead` Vault/Proofs/VaultExitFwdNV.lean:582-602 (21 L, largest); `openFeedRead` Vault/Proofs/VaultWitnessOpen.lean:299-319 (21 L, 19 identical)
  - `F43` (fuzzy, 48 dup lines): `flat_prefix` Vault/Proofs/VaultWitness248.lean:1299-1327 (29 L, largest); `flat_localSetup` Vault/Proofs/VaultWitness248.lean:1555-1583 (29 L, 25 identical); `flat_pref` Verify/PromiseVaultPayFwd.lean:10101-10126 (26 L, 23 identical)
  - `F28` (fuzzy, 71 dup lines): `delayed_settlement_of_ledger` Verify/PromiseVaultPayFwd.lean:6238-6315 (78 L, 71 identical); `delayed_full_settlement_of_ledger` Verify/PromiseVaultPayFwd.lean:8835-8917 (83 L, largest)
  - `F4` (fuzzy, 194 dup lines): `vault_cpi_tail_run` Verify/PromiseVaultPayFwd.lean:4734-5059 (326 L, largest); `vault_cpi_transfer7_exec` Verify/PromiseVaultPayFwd.lean:5064-5333 (270 L, 194 identical)
  - `F62` (fuzzy, 37 dup lines): `WithdrawSettled` Verify/PromiseVaultPayFwd.lean:5632-5676 (45 L, largest); `WithdrawFullSettled` Verify/PromiseVaultPayFwd.lean:8538-8582 (45 L, 37 identical)
  - `F64` (fuzzy, 35 dup lines): `vault_core_inputs` Verify/PromiseVaultPayFwd.lean:4239-4264 (26 L, 14 identical); `withdrawVault_cpi_writeback_of` Verify/PromiseVaultPayFwd.lean:4466-4504 (39 L, largest); `withdrawVault_cpi_writeback` Verify/PromiseVaultPayFwd.lean:4510-4540 (31 L, 21 identical)
  - `F68` (fuzzy, 34 dup lines): `wSplTransfer` Vault/Proofs/VaultWitness248.lean:1127-1164 (38 L, largest); `open_splTransfer` Verify/PromiseVaultPayFwd.lean:9411-9448 (38 L, 34 identical)
  - `F96` (fuzzy, 23 dup lines): `withdrawClock_slot_ok` Vault/Proofs/VaultCpiWithdraw.lean:240-278 (39 L, largest); `withdrawClock_slot_of_ok` Verify/PromiseVaultPayFwd.lean:1606-1644 (39 L, 23 identical)
  - `F97` (fuzzy, 23 dup lines): `agaveTxBounds_of_le` Vault/Proofs/VaultWitness248.lean:802-828 (27 L, 23 identical); `witness_agaveTxBounds` Verify/PromiseVaultPayFwd.lean:9132-9161 (30 L, largest)
  - `F109` (fuzzy, 22 dup lines): `withdrawVault_cpi_checked` Verify/PromiseVaultPayFwd.lean:5986-6014 (29 L, 22 identical); `withdrawVault_full_cpi_checked` Verify/PromiseVaultPayFwd.lean:8795-8826 (32 L, largest)
  - `F118` (fuzzy, 20 dup lines): `withdrawVault_zero_checked` Verify/PromiseVaultPayFwd.lean:7223-7253 (31 L, largest); `withdrawVault_full_zero_checked` Verify/PromiseVaultPayFwd.lean:7593-7622 (30 L, 20 identical)
  - `F60` (fuzzy, 38 dup lines): `vaultCoreLedger_of_audit` Vault/Proofs/VaultExitFwdNV.lean:61-122 (62 L, 38 identical); `mk_cpi_setup` Vault/Proofs/VaultSettleFwd.lean:307-371 (65 L, largest) → `vaultCoreLedger_of_audit` (VaultExitFwdNV.lean:61-122) re-derives `mk_cpi_setup` (VaultSettleFwd.lean:307-371): call it
  - `F105` (fuzzy, 22 dup lines): `byteArrayReadU64_requestWithdrawIx` Vault/Proofs/Vault.lean:146-182 (37 L, 22 identical); `ixReq_withdrawVaultIx` Vault/Proofs/VaultExitFwd.lean:39-76 (38 L, largest)
  - `F104` (fuzzy, 22 dup lines): `WithdrawPayEffects` Vault/Audit/VaultCpi.lean:124-159 (36 L, largest); `WithdrawZeroEffects` Vault/Audit/VaultCpi.lean:166-190 (25 L, 22 identical)
  - `F89` (fuzzy, 25 dup lines): `isWritable_of_metaIsWritable` Vault/Proofs/Vault.lean:97-122 (26 L, largest); `isWritable_of_metaIsWritable` Vault/Proofs/VaultCpiWithdraw.lean:82-107 (26 L, 25 identical)
  - `F91` (fuzzy, 24 dup lines): `readData_u32_sPreCpi` Vault/Proofs/VaultCpiWithdraw.lean:375-401 (27 L, 20 identical); `readData_u64_sPreCpi` Vault/Proofs/VaultCpiWithdraw.lean:403-449 (47 L, largest); `readData_pubkey_sPreCpi` Vault/Proofs/VaultCpiWithdraw.lean:451-476 (26 L, 4 identical)
  - `F45` (fuzzy, 46 dup lines): `requestWithdrawBooksAndAuthNV_proved` Vault/Proofs/Vault.lean:1411-1478 (68 L, largest); `requestWithdrawRejectsUnauthorizedOrInvalidNV_proved` Vault/Proofs/Vault.lean:1480-1545 (65 L, 46 identical)
  - `F54` (fuzzy, 40 dup lines): `poly_cpi_settled` Vault/Proofs/VaultWitness248.lean:885-906 (22 L, 17 identical); `poly_full_cpi_settled` Vault/Proofs/VaultWitness248.lean:908-931 (24 L, largest); `poly_full_zero_settled` Vault/Proofs/VaultWitness248.lean:933-952 (20 L, 15 identical); `poly_full_zero_step` Vault/Proofs/VaultWitnessOp29.lean:29-45 (17 L, 8 identical) → `poly_cpi_settled` / `poly_full_cpi_settled` / `poly_full_zero_settled` / `poly_full_zero_step`: one lemma over (partial | full) x (cpi | zero)
  - `F65` (fuzzy, 34 dup lines): `flat_funded` Vault/Proofs/VaultWitness248.lean:1269-1297 (29 L, largest); `open0_funded` Vault/Proofs/VaultWitnessOpen.lean:321-343 (23 L, 12 identical); `open_funded` Verify/PromiseVaultPayFwd.lean:9743-9764 (22 L, 11 identical); `flat_funded` Verify/PromiseVaultPayFwd.lean:10195-10213 (19 L, 11 identical) → `flat_funded` / `open0_funded` / `open_funded`: one fixture-funding lemma
  - (clusters F49, F44, F66: every copy already counted in an earlier cluster; each decl is counted once)
  - `foPflHdrRead` Vault/Proofs/VaultExitFwdNV.lean:316-329 ≅ `openPflHdrRead` Vault/Proofs/VaultWitnessOpen.lean:173-186 (alpha A40); `foAmmFields` / `openAmmFields` (E29), `foFeedFields` / `openFeedFields` (E39); `parseVault5RawLocal` Vault/Proofs/VaultWitnessMatured.lean:71-85 = `parseVault5Raw` Verify/PromiseVaultDelayedExitFwd.lean:743-757 (alpha A38)
  - whole files (raw wc -l): VaultWitness248 1,806; VaultWitnessMatured 1,184; VaultWitnessOpen 1,523; VaultSettleClock 1,218 / SettleFwd 1,400 / SettlePre 1,399 (Op 9) vs VaultExitFwd 1,929 (Op 3)
- **Single home:** `Vault/Proofs/VaultExitFwd.lean` (Op 3 kit) + `Vault/Audit/VaultCpi.lean` promise; one fixture module for the `fo*` / `open*` field tables
- **Change:** prove W1–W3 as instances of `withdrawVaultSettles_proved` (as W6 already is) and Op 9 on Op 3's post-pre kit; the `fo*` / `open*` twins become one parametric fixture
- **Delete:** the Witness248 / WitnessOpen copies listed above and the matching PromiseVaultPayFwd twins (`*_full_*` vs plain)
- **Supersedes #264 row / review item:** #264 47ccb3a row (W1–W3 instances ~−2,000; Op 9 sharing Op 3 kit ~−1,500); REVIEW-47ccb3a §4

### DUP-21 Core vault-bucket proofs: insurance / buffer / reward / collateral arms proved one by one

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `A1` (alpha, 68 dup lines): `marketTransfers_insurance` Verify/AbstractVaultSpecsCollateral.lean:1049-1116 (68 L, largest); `marketTransfers_buffer` Verify/AbstractVaultSpecsCollateral.lean:1118-1185 (68 L, 45 identical)
  - `F31` (fuzzy, 66 dup lines): `withdraw_read_ok` Verify/AbstractCompanionSuite.lean:949-1053 (105 L, largest); `payout_read_ok` Verify/AbstractCompanionSuite.lean:1076-1179 (104 L, 66 identical)
  - `A4` (alpha, 42 dup lines): `withdrawInsuranceBooksAndAuth_proved` Core/Proofs/BufferAndInsSafety.lean:259-300 (42 L, largest); `withdrawBufferBooksAndAuth_proved` Core/Proofs/BufferAndInsSafety.lean:374-415 (42 L, 32 identical)
  - `A6` (alpha, 38 dup lines): `mk_wIns_nv` Core/Proofs/BufferAndIns.lean:764-801 (38 L, largest); `mk_wBuf_nv` Core/Proofs/BufferAndIns.lean:880-917 (38 L, 21 identical)
  - `A8` (alpha, 36 dup lines): `withdrawInsuranceRejectsUnauthorizedNV_proved` Core/Proofs/BufferAndIns.lean:809-820 (12 L, largest); `depositBufferRejectsUnsignedNV_proved` Core/Proofs/BufferAndIns.lean:867-878 (12 L, 4 identical); `withdrawBufferRejectsUnauthorizedNV_proved` Core/Proofs/BufferAndIns.lean:925-936 (12 L, 4 identical); `claimRewardRejectsUnauthorizedNV_proved` Core/Proofs/BufferAndIns.lean:989-1000 (12 L, 4 identical)
  - `A11` (alpha, 27 dup lines): `dexSolvent_sub_insurance` Core/Proofs/BufferAndInsSafety.lean:123-131 (9 L, largest); `dexSolvent_sub_buffer` Core/Proofs/BufferAndInsSafety.lean:142-150 (9 L, 4 identical); `dexSolvent_sub_rewards` Core/Proofs/BufferAndInsSafety.lean:152-160 (9 L, 4 identical); `dexSolvent_sub_capital` Core/Proofs/Withdraw.lean:145-153 (9 L, 3 identical)
  - `A31` (alpha, 16 dup lines): `dexSolvent_add_buffer` Core/Proofs/BufferAndInsSafety.lean:133-140 (8 L, largest); `dexSolvent_add_capital` Core/Proofs/Cash.lean:367-374 (8 L, 3 identical); `dexSolvent_add_insurance` Core/Proofs/Cash.lean:376-383 (8 L, 3 identical)
  - `A24` (alpha, 20 dup lines): `op9_pre_facts` Core/Proofs/BufferAndInsSafety.lean:164-183 (20 L, largest); `op25_pre_facts` Core/Proofs/BufferAndInsSafety.lean:185-204 (20 L, 13 identical)
  - `A18` (alpha, 21 dup lines): `dispatch_initDex_eq` Core/Proofs/AdminAndOracle.lean:548-554 (7 L, largest); `dispatch_createMarket_eq` Core/Proofs/AdminAndOracle.lean:1388-1394 (7 L, 4 identical); `dispatch_op9_eq` Core/Proofs/BufferAndInsSafety.lean:47-53 (7 L, 3 identical); `dispatch_op25_eq` Core/Proofs/BufferAndInsSafety.lean:63-69 (7 L, 3 identical)
  - `E56` (exact, 6 dup lines): `vaultLive_to_transferFunds` Core/Proofs/BufferAndInsSafety.lean:109-111 (3 L, largest); `cash_vaultLive_to_transferFunds` Core/Proofs/Cash.lean:58-60 (3 L, 2 identical); `vaultLive_to_transferFunds` Core/Proofs/Withdraw.lean:57-59 (3 L, 3 identical)
  - `F23` (fuzzy, 79 dup lines): `draw_dispatch_ok` Core/Proofs/BufferAndIns.lean:186-344 (159 L, largest); `op21_dispatch_ok_of` Core/Proofs/BufferAndIns.lean:608-737 (130 L, 79 identical)
  - `F20` (fuzzy, 86 dup lines): `dep_forward_run` Core/Proofs/Cash.lean:759-908 (150 L, 86 identical); `depCore_dispatch_ok_gen` Insurance/Proofs/InsuranceCpiNVCore.lean:108-318 (211 L, largest)
  - `F24` (fuzzy, 38 dup lines): `depositBufferBooksAndSolvency_proved` Core/Proofs/BufferAndInsSafety.lean:318-358 (41 L, 18 identical); `claimRewardBooksAndAuth_proved` Core/Proofs/BufferAndInsSafety.lean:433-496 (64 L, largest); `depositCollateralBooksAndOwner_proved` Core/Proofs/Cash.lean:436-487 (52 L, 9 identical); `depositInsuranceBooksAndSolvency_proved` Core/Proofs/Cash.lean:511-560 (50 L, 11 identical) → the 6 `*BooksAnd{Auth,Solvency,Owner}_proved` share the read / transfer skeleton: one bucket-parametric lemma
  - `F116` (fuzzy, 20 dup lines): `depositCollateralBooksAndOwnerNV_proved` Core/Proofs/Cash.lean:1036-1082 (47 L, largest); `depositInsuranceBooksAndSolvencyNV_proved` Core/Proofs/Cash.lean:1100-1146 (47 L, 20 identical) → `depositCollateralBooksAndOwnerNV_proved` / `depositInsuranceBooksAndSolvencyNV_proved`: one NV over the deposit bucket
  - `F117` (fuzzy, 20 dup lines): `depositHandler_bounded` Verify/AbstractVaultSpecsCollateral.lean:92-160 (69 L, largest); `payoutHandler_bounded` Verify/AbstractVaultSpecsCollateral.lean:463-504 (42 L, 20 identical) → `depositHandler_bounded` / `payoutHandler_bounded`: one bounded lemma over the shared vault read prefix (REVIEW-9164c2e §7)
  - (clusters F22, F58, F93, F110: every copy already counted in an earlier cluster; each decl is counted once)
  - `Checks.payout_read_ok` Verify/PromiseCoreDebitFwd.lean:182-283 (102) re-peels the same read as `payout_read_ok` Verify/AbstractCompanionSuite.lean:1076-1179
  - dead after the 9164c2e port (grep -rnw at a3360a7): `vaultKeys` / `signedTail` Verify/AbstractCompanionSuite.lean:900-909 have 1 reference each (the definition); `custody_ok` Verify/PromiseCoreDebitFwd.lean:99-115 has 3, all inside that file
  - `withdrawInsuranceRejectsUnauthorized_proved` / `withdrawBufferRejectsUnauthorized_proved` Core/Proofs/BufferAndInsSafety.lean:302-316 / 417-431 (alpha A36); `depositCollateral…` / `depositInsuranceRejectsUnsignedNV_proved` Core/Proofs/Cash.lean:1084-1098 / 1148-1162 (alpha A37)
- **Single home:** one bucket-parametric lemma per shape over `payoutHandler (authOff bucketOff dexBucketOff)` / `depositHandler` (the Impl is already parametric: Core/Impl/VaultPayoutsDsl.lean:44, Core/Impl/Cash.lean:67)
- **Change:** state `marketTransfers`, `*_read_ok`, `*BooksAndAuth_proved`, `*RejectsUnauthorized*`, `dexSolvent_{add,sub}` once over the bucket offset; derive the read peels from `payoutHandler_eval_ok_iff` + `_bounded` (run = eval)
- **Delete:** the per-bucket copies (2 of 3 `marketTransfers_*`, both PCDF / ACS read peels, 3 of 4 NV / dexSolvent twins)
- **Supersedes #264 row / review item:** REVIEW-9164c2e §7 (marketTransfers ~−110; read peels ~−150; dead 43)

### DUP-22 Core DSL-spec Verify bridges re-prove SDK-level lemmas per op (b524fb4 wave)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F53` (fuzzy, 41 dup lines): `writeU64_mem_byte` Verify/ClearDeadLegDslSpec.lean:165-206 (42 L, largest); `writeU64_mem_byte` Verify/InitDexDslSpec.lean:22-63 (42 L, 41 identical)
  - `F101` (fuzzy, 23 dup lines): `readU64_mem_byte` Verify/ClearDeadLegDslSpec.lean:228-251 (24 L, largest); `readU64_mem_byte` Verify/InitDexDslSpec.lean:65-88 (24 L, 23 identical)
  - `F75` (fuzzy, 31 dup lines): `dexSpec_check_ok` Verify/CreateMarketDslSpec.lean:107-153 (47 L, 31 identical); `freshSpec_check_ok` Verify/InitDexDslSpec.lean:245-295 (51 L, largest)
  - `F88` (fuzzy, 25 dup lines): `mkt_w0_magic` Verify/CreateMarketDslSpec.lean:24-45 (22 L, largest); `mkt_w0_maxFront` Verify/CreateMarketDslSpec.lean:62-78 (17 L, 7 identical); `dex_w0_magic` Verify/InitDexDslSpec.lean:90-111 (22 L, 18 identical) → `mkt_w0_magic` / `mkt_w0_maxFront` / `dex_w0_magic`: one word-0 readback lemma over (offset, width) via L-BYTES
  - (clusters F208: every copy already counted in an earlier cluster; each decl is counted once)
  - `readU64_congr` Verify/ClearDeadLegDslSpec.lean:253-267 = Verify/InitDexDslSpec.lean:441-455 (exact E20)
  - `check_run_iff` Verify/ClaimResolvedDslSpec.lean:345-350 ≅ Verify/InitDexDslSpec.lean:230-235; `scalar_bind_ok` Verify/AbstractSimpleSpecs.lean:2216-2225 ≅ Verify/TypedOracleAdapterSpecs.lean:62-71; `cond_eval_ok` :2244-2253 ≅ :87-96; `req_ok` Core/Proofs/AdminAndOracle.lean:32-36 ≅ Verify/ClaimResolvedFwdSpec.lean:20-22
  - `progSpec_check_ok` Verify/ClaimResolvedDslSpec.lean:385-445 (61) — third AccountSpec run lemma next to F75's `freshSpec_check_ok` / `dexSpec_check_ok`
  - `optArgU64_run_ok` / `optArgPubkeyOr_run_ok` Verify/CreateMarketDslSpec.lean:155-178 (23) — the lean-svm `ixOptU64_run_eq` / `ixOptPubkey_run_eq` (#28, pinned) are the same facts
  - `getClockSlot_ok` Verify/TypedOracleAdapterSpecs.lean:97-186 (90) ≈ `AbstractSimpleSpecs.clock`; `checkedAddScalar_ok` Verify/CreateMarketDslSpec.lean:180-197 (18) for `checkedAddScalar` Core/Impl/InitOpsDsl.lean:34 = `Scalar.add`
  - hand NEv peel: `claimPayout_specs_ok` / `_tail_ok` / `_body_ok` / `_compute_ok` / `_run_backward` Verify/ClaimResolvedDslSpec.lean:516-828 (308) + `claimPayout_run_forward` Verify/ClaimResolvedFwdSpec.lean:164-379 (216) instead of `VerifiedHandlerNEv.backward_ok` / `performs`
- **Single home:** lean-svm run-level kit (#38 + L-RUNKIT gap: `AccountSpec.check_run_iff`, `findMapList_run_iff`, `Query.check` step, `wordStores` byte lemmas); the NEv generic theorems for Op 17
- **Change:** delete each per-op copy once the kit lemma exists; Op 17 calls `backward_ok` / `performs` like Op 4's `updateOracle_backward`; `checkedAddScalar` → `Scalar.add` (program, DUP-small Core)
- **Depends on:** lean-svm#128 #38 (on main, unpinned) + L-RUNKIT gap; #28 (pinned) for the optArg lemmas
- **Supersedes #264 row / review item:** #264 b524fb4 row (≈ 875 now, up to ≈ 2,600); REVIEW-b524fb4 §5 (i)–(iv)

### DUP-23 Liquidation proofs: mode 0 / mode 1 forward chains and their Aux twins

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F2` (fuzzy, 239 dup lines): `handleLiquidateDsl_mode1_full_fwd` Core/Proofs/LiquidateDslNV.lean:27-217 (191 L, 165 identical); `handleLiquidateDsl_mode1_part_fwd` Core/Proofs/LiquidateDslNV.lean:219-440 (222 L, largest); `handleLiquidateDsl_mode0_fwd` Core/Proofs/LiquidateDslNVMode0.lean:902-1013 (112 L, 74 identical)
  - `F3` (fuzzy, 206 dup lines): `liq0_stage2_fresh` Core/Proofs/LiquidateDslNVMode0.lean:488-799 (312 L, 206 identical); `liq1_stage2a_fresh` Core/Proofs/LiquidateDslNVMode1Pre.lean:285-666 (382 L, largest)
  - `F8` (fuzzy, 134 dup lines): `liq0_stage1_settle` Core/Proofs/LiquidateDslNVMode0.lean:277-486 (210 L, 134 identical); `liq1_stage1_settle` Core/Proofs/LiquidateDslNVMode1Pre.lean:38-283 (246 L, largest)
  - `F11` (fuzzy, 116 dup lines): `zeroWordsLoop_readU64_disj` Core/Proofs/LiquidateDslMode1.lean:83-127 (45 L, 31 identical); `zeroWordsLoop_readU64_zero` Core/Proofs/LiquidateDslMode1.lean:129-187 (59 L, largest); `zeroWordsLoop_readU64_disj_aux` Core/Proofs/LiquidateDslMode1Aux.lean:28-71 (44 L, 30 identical); `zeroWordsLoop_readU64_zero_aux` Core/Proofs/LiquidateDslMode1Aux.lean:73-131 (59 L, 55 identical)
  - `F85` (fuzzy, 26 dup lines): `freeLegIfEmpty_rawBasis_zero` Core/Proofs/LiquidateDslMode1.lean:189-227 (39 L, 26 identical); `freeLegIfEmpty_cap_lock_eq` Core/Proofs/LiquidateDslMode1Aux.lean:622-675 (54 L, largest)
  - `A15` (alpha, 24 dup lines): `dex_readBytes_eq_read` Core/Proofs/LiquidateDslModes.lean:190-213 (24 L, largest); `pfl_readBytes_eq_read` Core/Proofs/LiquidateDslModes.lean:244-267 (24 L, 11 identical)
  - `E11` (exact, 20 dup lines): `dm_to_mktRulesFrozen` Core/Proofs/LiquidateDslHelpers.lean:616-635 (20 L, largest); `dm_to_mktRulesFrozen` Core/Proofs/TradeAndLiqHelpers.lean:111-130 (20 L, 20 identical)
  - `F74` (fuzzy, 31 dup lines): `dexStep_bucketSum_eq` Core/Proofs/LiquidateDslHelpers.lean:566-605 (40 L, largest); `dexStep_bucketSum_eq` Core/Proofs/TradeAndLiqHelpers.lean:46-81 (36 L, 31 identical)
  - (clusters F102, F170: every copy already counted in an earlier cluster; each decl is counted once)
  - `unpackLiq7Flat_to_unpack` Verify/AbstractTradeAndLiqSpecs.lean:307-322 = `unpackLiq7Flat_to_unpack_wl` Verify/PromiseCoreWaveHandlersLiq.lean:312-327 (exact E17)
- **Single home:** Core/Proofs/LiquidateDslMode1.lean (the non-Aux zeroWordsLoop lemmas) and one stage-1 / stage-2 kit parametric in `mode`
- **Change:** `zeroWordsLoop_readU64_{disj,zero}` Core/Proofs/LiquidateDslMode1.lean:83-187 and the `_aux` versions Core/Proofs/LiquidateDslMode1Aux.lean:28-131 have identical statements; the diff (tools pairdiff) is the self-name and one or two `have` names inside the proof. Both are `private`, which is why the copy exists: make the Aux pair public and delete the Mode1 pair (LiquidateDslMode1.lean already imports LiquidateDslMode1Aux, line 1); prove `liq{0,1}_stage1_settle` / `liq{0,1}_stage2*_fresh` once over `mode`; `dm_to_mktRulesFrozen` and `dexStep_bucketSum_eq` live in one helpers file
- **Supersedes #264 row / review item:** new (not on #264)

### DUP-24 Core misc proof twins (Proofs ↔ Verify)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `A7` (alpha, 38 dup lines): `handleClearDeadLeg_eq` Core/Proofs/WindDown.lean:1363-1400 (38 L, largest); `handleClearDeadLeg_eq` Verify/PromiseCoreCranksFwd.lean:386-423 (38 L, 37 identical)
  - `F34` (fuzzy, 59 dup lines): `settleAndRefreshLeg_keeps_side_fields` Core/Proofs/WindDown.lean:972-1092 (121 L, largest); `settle_keeps_leg_meta` Verify/ClearDeadLegFwdSpec.lean:231-330 (100 L, 59 identical)
  - `F42` (fuzzy, 50 dup lines): `op5_initPortfolio_fwd` Core/Proofs/AdminAndOracle.lean:646-715 (70 L, 50 identical); `nv_initPortfolio_fwd` Core/Proofs/LedgerNVHelpers.lean:529-604 (76 L, largest)
  - `F16` (fuzzy, 104 dup lines): `initDex_tokProg_and_splAmount` Core/Proofs/AdminAndOracle.lean:190-351 (162 L, 104 identical); `initDex_vault_native_fields` Verify/LedgerTraceInitDexAccounting.lean:153-364 (212 L, largest)
  - `A21` (alpha, 21 dup lines): `readU64_byte1_eq_readU8` Verify/TypedRefreshDslBridge.lean:66-86 (21 L, largest); `readU64_byte4_eq_readU8` Verify/TypedRefreshDslBridge.lean:88-108 (21 L, 14 identical)
  - `F57` (fuzzy, 39 dup lines): `core_step_preserves_ledger` Core/Proofs/LedgerC13.lean:156-215 (60 L, largest); `core_step_preserves_ledger_withCpi` Verify/CoreGenesisLedgerTrace.lean:90-148 (59 L, 39 identical)
  - `E8` (exact, 24 dup lines): `scopedTypedWorld` Core/Proofs/LedgerC13.lean:98-121 (24 L, largest); `worldOfScoped` Verify/CoreGenesisLedgerTrace.lean:41-64 (24 L, 23 identical)
  - `F59` (fuzzy, 38 dup lines): `closeAccount_bounded` Core/Proofs/SimpleOpsDsl.lean:215-264 (50 L, 38 identical); `closeAccount_bounded_aux` Verify/AbstractSimpleSpecs.lean:2523-2596 (74 L, largest)
  - `F79` (fuzzy, 28 dup lines): `setMatcher_clear_handler_refines_dispatch` Core/Proofs/Core.lean:257-297 (41 L, 28 identical); `setMatcher_bind_handler_refines_dispatch` Core/Proofs/Core.lean:301-344 (44 L, largest)
  - `F81` (fuzzy, 27 dup lines): `dmp_entry_extract` Core/Proofs/WindDown.lean:722-770 (49 L, 27 identical); `dmpEntry_full` Verify/PromiseCoreWaveHandlersTrade.lean:547-596 (50 L, largest)
  - `F86` (fuzzy, 26 dup lines): `openChain_inv` Core/Proofs/WithdrawNV.lean:859-902 (44 L, 26 identical); `globalInv_nonzero_cachedIm_witness` Verify/PromiseCoreCompiledBridge.lean:351-395 (45 L, largest)
  - `F100` (fuzzy, 23 dup lines): `u32_write_self` Verify/AbstractSimpleSpecs.lean:1417-1444 (28 L, largest); `writeU32_readU32_self` Verify/PromiseCoreWindDownFwd.lean:394-421 (28 L, 23 identical)
  - `F76` (fuzzy, 30 dup lines): `initPortfolio_refines_dispatch` Core/Proofs/SimpleOpsDsl.lean:106-128 (23 L, largest); `resolveMarket_refines_dispatch` Core/Proofs/SimpleOpsDsl.lean:190-211 (22 L, 13 identical); `closeAccount_refines_dispatch` Core/Proofs/SimpleOpsDsl.lean:348-370 (23 L, 17 identical) → `initPortfolio` / `resolveMarket` / `closeAccount_refines_dispatch` Core/Proofs/SimpleOpsDsl.lean: one lemma over the handler (each is `unpackN` + `unroll` + `Refines*`)
  - `F78` (fuzzy, 29 dup lines): `bufIns_vaultLive` Core/Proofs/BufferAndIns.lean:111-126 (16 L, 9 identical); `liq0_vaultLive` Core/Proofs/LiquidateDslNVBase.lean:137-153 (17 L, 11 identical); `liq1_vaultLive` Core/Proofs/LiquidateDslNVBase.lean:155-173 (19 L, largest); `open_vaultLive` Core/Proofs/WithdrawNV.lean:65-81 (17 L, 9 identical) → `bufIns` / `liq0` / `liq1` / `open_vaultLive`: one `vaultLive_of_fixture` over the fixture record
  - `F94` (fuzzy, 23 dup lines): `activeLegCount_zero_of_all_inactive` Core/Proofs/LedgerC14.lean:24-41 (18 L, 14 identical); `sumActiveLegField_zero_of_all_inactive` Core/Proofs/LedgerC14.lean:43-62 (20 L, largest); `activeLegCount_congr` Core/Proofs/LedgerNVHelpers.lean:83-101 (19 L, 9 identical) → `activeLegCount_zero_of_all_inactive` / `sumActiveLegField_zero_of_all_inactive` / `activeLegCount_congr`: state the field-sum lemma once and derive the count as the `1`-field instance
  - `F147` (fuzzy, 15 dup lines): `certified_handler_forward_commit` Verify/PromiseCertifiedForward.lean:141-158 (18 L, 9 identical); `certified_handler_forward_canonical_commit` Verify/PromiseCertifiedForward.lean:165-183 (19 L, largest); `certified_handler_forward_direct_commit` Verify/PromiseCertifiedForward.lean:211-225 (15 L, 6 identical) → `certified_handler_forward_{,canonical_,direct_}commit` Verify/PromiseCertifiedForward.lean:141-225: one lemma over the commit form
  - (clusters A32, A39, F36: every copy already counted in an earlier cluster; each decl is counted once)
  - `extendedSignerOk_of_not_mem` Core/Proofs/LedgerC13.lean:123-130 = `extSignerOk_of_not_mem` Verify/CoreGenesisLedgerTrace.lean:66-73 (E42); `liveOp_isOutflow_eq_false_of_not` :143-150 = `liveOp_isOutflow_false_of_not` :75-82 (E43); `coreOk_exists_post` Core/Proofs/BufferAndInsSafety.lean:86-96 = `coreOk_exists_post_cash` Core/Proofs/Cash.lean:385-395 (E32)
- **Single home:** the Core/Proofs copy (Audit-facing); Verify imports it
- **Change:** Verify/CoreGenesisLedgerTrace.lean, Verify/PromiseCoreCranksFwd.lean, Verify/LedgerTraceInitDexAccounting.lean, Verify/PromiseCoreWaveHandlersTrade.lean import the Core/Proofs lemma instead of re-proving it
- **Supersedes #264 row / review item:** new

### DUP-25 SIMD-0460 safety wrappers (b909050): one-line instances and three copies of one skeleton

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `A2` (alpha, 60 dup lines): `startWindDown_strictDataReadSafe` Verify/Simd0460DslSafety.lean:131-140 (10 L, 4 identical); `clearMatcher_strictDataReadSafe` Verify/Simd0460DslSafety.lean:168-177 (10 L, 4 identical); `bindMatcher_strictDataReadSafe` Verify/Simd0460DslSafety.lean:206-215 (10 L, 5 identical); `updateOracle_strictDataReadSafe` Verify/Simd0460DslSafety.lean:266-275 (10 L, 4 identical); `initPortfolio_strictDataReadSafe` Verify/Simd0460DslSafety.lean:303-312 (10 L, 5 identical); `initDexCheck_strictDataReadSafe` Verify/Simd0460DslSafety.lean:344-353 (10 L, 4 identical); `finalizeProposal_strictDataReadSafe` Verify/Simd0460DslSafety.lean:605-616 (12 L, largest)
  - `A12` (alpha, 26 dup lines): `withdrawCollateral_growthReserve_invariant` Verify/Simd0460Safety.lean:258-265 (8 L, 2 identical); `insuranceClose_growthReserve_invariant` Verify/Simd0460Safety.lean:368-376 (9 L, largest); `vaultRequest_growthReserve_invariant` Verify/Simd0460Safety.lean:388-396 (9 L, 3 identical); `vaultCancel_growthReserve_invariant` Verify/Simd0460Safety.lean:398-406 (9 L, 4 identical)
  - `A14` (alpha, 24 dup lines): `resolveMarket_growthReserve_invariant` Verify/Simd0460Safety.lean:231-238 (8 L, largest); `claimPayout_growthReserve_invariant` Verify/Simd0460Safety.lean:240-247 (8 L, 3 identical); `closeAccount_growthReserve_invariant` Verify/Simd0460Safety.lean:249-256 (8 L, 3 identical); `vetoProposal_growthReserve_invariant` Verify/Simd0460Safety.lean:339-346 (8 L, 3 identical)
  - `F51` (fuzzy, 41 dup lines): `strictSizeEqWord_safe` Verify/Simd0460Safety.lean:83-121 (39 L, 27 identical); `strictSizeGeWord_safe` Verify/Simd0460Safety.lean:130-168 (39 L, 14 identical); `strictSizeEqPubkey_safe` Verify/Simd0460Safety.lean:178-227 (50 L, largest)
  - (clusters A17: every copy already counted in an earlier cluster; each decl is counted once)
  - `EvReadSafeBundle` Verify/Simd0460DslSafety.lean:34-40: all 9 references are inside that file (grep -rnw at a3360a7), no consumer outside it
- **Single home:** `growthReserve_poison_invariant` (generic) + one guard-parametric `strictSize_safe`
- **Change:** drop the 17 L2 wrappers and the 7 `*_strictDataReadSafe` restatements (callers use the generic lemma with the existing `_bounded`); merge `strictSize{Eq,Ge}Word_safe` / `strictSizeEqPubkey_safe` into one lemma over the guard
- **Depends on:** lean-svm: Query combinators carrying `strictRun` (REVIEW-b909050 Q5) removes the 17 mirror defs
- **Supersedes #264 row / review item:** #264 b909050 row (≈ −476); REVIEW-b909050 Q5

### DUP-26 Oracles: Adapter and EWMA proofs are renamed copies of each other

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `E1` (exact, 68 dup lines): `ewo_ba_readU64_of_mem` Oracles/Proofs/EwmaPyth.lean:387-454 (68 L, largest); `readU64_byteArray_of_mem` Oracles/Proofs/OracleAdapterCrankFrame.lean:236-303 (68 L, 67 identical)
  - `A54` (alpha, 12 dup lines): `ewo_ba_u64_eq` Oracles/Proofs/EwmaPyth.lean:34-45 (12 L, largest); `byteArrayReadU64_eq_of_bytes` Oracles/Proofs/OracleAdapterCrankFrame.lean:28-39 (12 L, 9 identical)
  - `E27` (exact, 12 dup lines): `ewo_bind_assoc` Oracles/Proofs/EwmaOracleCrank.lean:323-328 (6 L, largest); `solanaM_bind_assoc` Oracles/Proofs/OracleAdapterCrank.lean:245-250 (6 L, 5 identical); `oa_bind_assoc` Oracles/Proofs/OracleAdapterCrankPost.lean:553-558 (6 L, 5 identical)
  - `F35` (fuzzy, 59 dup lines): `ewo_postCpi_settling_stores` Oracles/Proofs/EwmaPyth.lean:199-292 (94 L, largest); `ewo_postCpi_live_stores` Oracles/Proofs/EwmaPyth.lean:294-385 (92 L, 59 identical)
  - `F37` (fuzzy, 55 dup lines): `oa_invokeOracleUpdate_bound` Oracles/Proofs/OraclesCpiBound.lean:809-907 (99 L, largest); `ewo_cpiUpdateOracle_bound` Oracles/Proofs/OraclesCpiBound.lean:909-992 (84 L, 55 identical)
  - `F38` (fuzzy, 54 dup lines): `ewo_cpiUpdateOracle_ok_payload` Oracles/Proofs/OraclesCpiHelper.lean:519-589 (71 L, 54 identical); `oa_invokeOracleUpdate_ok_payload` Oracles/Proofs/OraclesCpiHelper.lean:591-662 (72 L, largest)
  - `F77` (fuzzy, 30 dup lines): `ewo_crank_tail_settle_pres` Oracles/Proofs/EwmaOracleCrank.lean:790-824 (35 L, 30 identical); `ewo_crank_tail_live_pres` Oracles/Proofs/EwmaOracleCrank.lean:826-867 (42 L, largest)
  - `F80` (fuzzy, 28 dup lines): `ewmaUnknownOpRejects_proved` Oracles/Proofs/EwmaOracleCrank.lean:76-135 (60 L, largest); `adapterUnknownOpRejects_proved` Oracles/Proofs/OracleAdapterCommon.lean:228-276 (49 L, 28 identical)
  - `F95` (fuzzy, 23 dup lines): `ewo_cpiFree_skipAccounts` Oracles/Proofs/EwmaOracleCrank.lean:345-370 (26 L, 23 identical); `cpiFree_skipAccounts` Oracles/Proofs/OracleAdapterCrank.lean:97-124 (28 L, largest)
  - `F7` (fuzzy, 145 dup lines): `ewmaInitAuthAndBudget_proved` Oracles/Proofs/EwmaOracleInit.lean:928-1130 (203 L, largest); `ewmaTriggerSettleMonotonicAndFrame_proved` Oracles/Proofs/EwmaOracleSettle.lean:925-1087 (163 L, 87 identical); `adapterInitAuthAndPin_proved` Oracles/Proofs/OracleAdapterInit.lean:985-1132 (148 L, 58 identical)
  - (clusters A27: every copy already counted in an earlier cluster; each decl is counted once)
  - `ewo_ba_{u16,u32,pk}_eq` Oracles/Proofs/EwmaPyth.lean:20-64 ≅ `byteArrayRead{U16,U32,Pubkey}_eq_of_bytes` Oracles/Proofs/OracleAdapterCrankFrame.lean:12-55 (exact E50 for the u32 pair, fuzzy F204 for the pubkey pair); `ewmaImmutableEq_of_bytes` EwmaPyth.lean:66-159 (94) ≅ `adapterImmutableEq_of_bytes` OracleAdapterCrankFrame.lean:57-100 (44)
  - `ewmaCrank_slot0_post_and_frame` Oracles/Proofs/EwmaPyth.lean:456-658 (203) ≅ `adapterCrank_slot0_post_and_frame` Oracles/Proofs/OracleAdapterCrankFrame.lean:305-503 (199)
  - init write lemmas: `storeU8` / `storeU32` / `storeU64` / `pubkeyCopy` / `zeroWords` Oracles/Proofs/EwmaOracleInitHelper.lean:72-149 ≅ Oracles/Proofs/OracleAdapterInit.lean:96-165 (alpha A49-A52, A43); `ewo_wspan_to_inSpanNat` :59-70 = `wspan_to_inSpanNat` :82-94 (E28); `ewo_w16_out` EwmaPyth.lean:161-174 = `writeU16_mem_outside` OracleAdapterCrankPost.lean:453-466 (E23); `ewoInitLive` / `oaInitLive` (A53)
- **Single home:** Oracles/Proofs/OracleAdapterCrankFrame.lean + OracleAdapterInit.lean (or lean-svm L-BYTES for the byte lemmas)
- **Change:** EWMA proofs import the Adapter lemmas; the two 200-line slot-0 post/frame lemmas become one lemma over the shared 5-account crank shape; init write lemmas move to one `WritesInSpan` kit
- **Depends on:** L-BYTES (optional home in lean-svm)
- **Supersedes #264 row / review item:** #264 e48f1b4 row (≈ −300); REVIEW-e48f1b4 §6

### DUP-27 Insurance proofs: per-op copies of chain, slot-read, frame and System-CPI lemmas

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `E2` (exact, 48 dup lines): `mkInsChain_mem` Insurance/Proofs/Insurance.lean:295-306 (12 L, largest); `core_mkInsChain_mem` Insurance/Proofs/InsuranceCpiNVCore.lean:29-40 (12 L, 10 identical); `dep_mkInsChain_mem` Insurance/Proofs/InsuranceCpiNVDepBase.lean:33-44 (12 L, 10 identical); `mkInsChain_mem` Insurance/Proofs/InsuranceCpiNVWdr.lean:33-44 (12 L, 12 identical); `mkInsChain_mem'` Insurance/Proofs/InsuranceExitNV.lean:90-101 (12 L, 11 identical)
  - `A33` (alpha, 16 dup lines): `slot_readU8_eq` Insurance/Proofs/InsuranceDeposit.lean:47-54 (8 L, largest); `slot_readU32_eq` Insurance/Proofs/InsuranceDeposit.lean:56-63 (8 L, 3 identical); `slot_readU64_eq` Insurance/Proofs/InsuranceDeposit.lean:65-72 (8 L, 3 identical)
  - `A41` (alpha, 14 dup lines): `parseStrict2_too_short` Insurance/Proofs/Insurance.lean:83-96 (14 L, largest); `parseStrict4_too_short` Insurance/Proofs/Insurance.lean:98-111 (14 L, 7 identical)
  - `A29` (alpha, 18 dup lines): `wdFixture_poolBound` Insurance/Proofs/InsuranceExitNV.lean:158-176 (19 L, largest); `del_poolBound` Insurance/Proofs/InsuranceExitNV.lean:404-421 (18 L, 9 identical)
  - `F6` (fuzzy, 156 dup lines): `systemAllocateInsPoolSigned_effect` Insurance/Proofs/Insurance.lean:1682-1958 (277 L, largest); `systemAssignInsPoolSigned_effect` Insurance/Proofs/Insurance.lean:1960-2186 (227 L, 156 identical)
  - `F9` (fuzzy, 134 dup lines): `cpiDeposit_slot_post` Insurance/Proofs/InsuranceOp1Rec.lean:17-183 (167 L, 134 identical); `cpiWithdraw_slot_post` Insurance/Proofs/InsuranceOp2Frame.lean:18-199 (182 L, largest)
  - `F50` (fuzzy, 42 dup lines): `op0_alloc_pres` Insurance/Proofs/InsuranceOp0Frame.lean:16-112 (97 L, largest); `op0_assign_pres` Insurance/Proofs/InsuranceOp0Frame.lean:114-195 (82 L, 42 identical)
  - `F99` (fuzzy, 23 dup lines): `requestWithdrawLocksQueueAndExitCapNV_proved` Insurance/Proofs/Insurance.lean:959-1000 (42 L, largest); `requestWithdrawRejectsInvalidQueueNV_proved` Insurance/Proofs/Insurance.lean:1002-1036 (35 L, 23 identical)
  - `E10` (exact, 22 dup lines): `defaultCpi_policy` Incentives/Proofs/IncentivesOp5Custody.lean:21-42 (22 L, largest); `defaultCpi_policy` Insurance/Proofs/Insurance.lean:1531-1552 (22 L, 22 identical)
  - `F71` (fuzzy, 33 dup lines): `systemTransfer_privs` Incentives/Proofs/IncentivesOp5SysCpi.lean:184-229 (46 L, 33 identical); `systemTransfer_privs` Insurance/Proofs/Insurance.lean:2636-2706 (71 L, largest)
  - `list_ge10` Insurance/Proofs/InsuranceDeposit.lean:274-288 = `wd_list_ge10` Insurance/Proofs/InsuranceWithdraw.lean:69-83 (E19); `commit_unchanged_of_apply` Insurance.lean:33-44 = `wd_commit_unchanged_of_apply` InsuranceWithdraw.lean:130-141 (E30); `insCpiOk_false_of_not_ok` (E37); `words_apply_other` (E46); `wdFixture_recBound` / `del_recBound` (A47); `cpiMetaAllowsWrite_of_one` Insurance.lean:1554-1566 = Incentives/Proofs/IncentivesOp5SysCpi.lean:21-33 (E25)
  - frame kits (raw wc -l): InsuranceCpiFrames 868, DirectFrame 809, FrameKit 987, Op0Frame 911, Op2Frame 698, OpFrames 621, OwnerFrame 206
- **Single home:** Insurance/Proofs/Insurance.lean for the shared lemmas; a generic "pid-owned account not in the metas is unchanged by commit" frame in lean-svm (L-FRAME) for the frame kits; the System-CPI effect lemmas (`systemAllocate/Assign*_effect`, `systemTransfer_privs`) next to lean-svm `CPI.systemAllocateSigned`
- **Change:** delete the `wd_*` / `dep_*` / `core_*` / `'` prefixed copies and import; replace the 7 frame kits by L-FRAME instances
- **Depends on:** L-FRAME for the frame kits
- **Supersedes #264 row / review item:** #264 47ccb3a row (insurance frame lemmas → one generic lean-svm commit frame, ~−3,000)

### DUP-28 Incentives proofs: list / parse helpers in 3 files and per-op step twins

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `E5` (exact, 32 dup lines): `len_ge_of_parse_op4` Incentives/Proofs/IncentivesEpochInvOp4.lean:38-53 (16 L, largest); `len_ge_of_parse_op68` Incentives/Proofs/IncentivesEpochInvOp68.lean:39-54 (16 L, 15 identical); `len_ge_of_parse` Incentives/Proofs/IncentivesEpochInvStepOps.lean:66-81 (16 L, 15 identical)
  - `E15` (exact, 16 dup lines): `list_extract4_op4` Incentives/Proofs/IncentivesEpochInvOp4.lean:29-36 (8 L, largest); `list_extract4_op68` Incentives/Proofs/IncentivesEpochInvOp68.lean:30-37 (8 L, 7 identical); `list_extract4` Incentives/Proofs/IncentivesEpochInvStepOps.lean:33-40 (8 L, 7 identical)
  - `E22` (exact, 14 dup lines): `list_extract3_op4` Incentives/Proofs/IncentivesEpochInvOp4.lean:21-27 (7 L, largest); `list_extract3_op68` Incentives/Proofs/IncentivesEpochInvOp68.lean:22-28 (7 L, 6 identical); `list_extract3` Incentives/Proofs/IncentivesEpochInvStepOps.lean:25-31 (7 L, 6 identical)
  - `F1` (fuzzy, 271 dup lines): `step_op8` Incentives/Proofs/IncentivesEpochInv.lean:126-559 (434 L, 271 identical); `step_op4` Incentives/Proofs/IncentivesEpochInvSteps.lean:377-838 (462 L, largest)
  - `F10` (fuzzy, 122 dup lines): `op5_step2_setup` Incentives/Proofs/IncentivesOp5NV.lean:433-675 (243 L, 122 identical); `op5_step1_setup` Incentives/Proofs/IncentivesOp5Step1.lean:345-641 (297 L, largest)
  - `F30` (fuzzy, 67 dup lines): `pda3_decode_seedGroup` Incentives/Proofs/IncentivesCpiFwdHelpers.lean:82-156 (75 L, 67 identical); `pda3_signedBySeeds` Incentives/Proofs/IncentivesCpiFwdHelpers.lean:158-241 (84 L, largest)
  - `F48` (fuzzy, 45 dup lines): `poolScoreState_of_preserved` Incentives/Proofs/IncentivesScoreLedger.lean:404-461 (58 L, 45 identical); `poolScoreState_of_erase_chk` Incentives/Proofs/IncentivesScoreLedger.lean:463-544 (82 L, largest)
  - `F55` (fuzzy, 40 dup lines): `op4_kind1_of_ok` Incentives/Proofs/IncentivesAdminArmsNV.lean:59-106 (48 L, largest); `op4_kind0_of_ok` Incentives/Proofs/IncentivesLiveCap.lean:141-188 (48 L, 40 identical)
  - `F69` (fuzzy, 34 dup lines): `op8_kind0_of_ok` Incentives/Proofs/IncentivesAdminArmsNV.lean:122-163 (42 L, 34 identical); `op8_kind1_of_ok` Incentives/Proofs/IncentivesAdminArmsNV.lean:178-220 (43 L, largest)
  - `F98` (fuzzy, 23 dup lines): `closeChk_extra` Incentives/Proofs/IncentivesClose.lean:258-301 (44 L, largest); `op6_meta` Incentives/Proofs/IncentivesEpochInvOp68.lean:284-320 (37 L, 23 identical)
  - `F106` (fuzzy, 22 dup lines): `Op3ClaimEpochForward` Incentives/Audit/Incentives.lean:574-605 (32 L, largest); `Op3ClaimEpochForwardFromLedger` Incentives/Audit/Incentives.lean:609-639 (31 L, 22 identical)
  - `F112` (fuzzy, 21 dup lines): `splV1_mintTo_checks` Incentives/Proofs/IncentivesClaim.lean:822-850 (29 L, largest); `splV1_mintTo_auth_checks` Incentives/Proofs/IncentivesPdaBind.lean:388-413 (26 L, 21 identical)
  - `F107` (fuzzy, 22 dup lines): `op3_mid_header_mem` Incentives/Proofs/IncentivesClaimOp3.lean:25-91 (67 L, largest); `mid_hdr_eq_of_writes` Incentives/Proofs/IncentivesCpiFwdHelpers.lean:523-571 (49 L, 22 identical) → `op3_mid_header_mem` (IncentivesClaimOp3.lean:25-91) vs `mid_hdr_eq_of_writes` (IncentivesCpiFwdHelpers.lean:523-571): keep the helper, derive the Op 3 instance
  - `arms_live_of_list` Incentives/Proofs/IncentivesAdminArmsNV.lean:18-30 = `live_of_list` Incentives/Proofs/IncentivesLiveCap.lean:190-202 (E24); `dataPtr_toNat_eq` / `keyPtr_toNat_eq` Incentives/Proofs/IncentivesHelpers.lean:169-193 (A56)
- **Single home:** Incentives/Proofs/IncentivesHelpers.lean for `list_extract{3,4}` / `len_ge_of_parse` / `live_of_list`
- **Change:** delete the `_op4` / `_op68` suffixed copies (IncentivesEpochInvOp4.lean:21-53, IncentivesEpochInvOp68.lean:22-54) and import; `Op3ClaimEpochForwardFromLedger` Incentives/Audit/Incentives.lean:609-639 restates `Op3ClaimEpochForward` :574-605 with one premise swapped: state it as an implication between the two premises
- **Supersedes #264 row / review item:** new (Verify growth of a3360a7, not yet on #264)

### DUP-29 Governance proofs: lock / unlock and init / create step-fact twins

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F0` (fuzzy, 384 dup lines): `lock_step_facts` Governance/Proofs/GovernanceLock.lean:96-710 (615 L, 384 identical); `unlock_step_facts` Governance/Proofs/GovernanceUnlockRev.lean:391-1094 (704 L, largest)
  - `F18` (fuzzy, 99 dup lines): `initRealm_step_facts` Governance/Proofs/GovernanceOpsInitCreate.lean:271-496 (226 L, 99 identical); `createProposal_step_facts` Governance/Proofs/GovernanceOpsInitCreate.lean:577-845 (269 L, largest)
  - `A22` (alpha, 21 dup lines): `finalize_outcome` Governance/Proofs/Helpers.lean:453-473 (21 L, largest); `veto_outcome` Governance/Proofs/Helpers.lean:475-495 (21 L, 10 identical)
  - `F46` (fuzzy, 46 dup lines): `unlockPrefix_runs_partial` Governance/Proofs/GovernanceUnlockFwd.lean:100-218 (119 L, largest); `unlockPrefix_runs` Verify/PromiseGovIncRewardFwd.lean:62-165 (104 L, 46 identical)
  - `F119` (fuzzy, 20 dup lines): `finalize_eval_extra` Governance/Proofs/Governance.lean:68-112 (45 L, 20 identical); `veto_eval_extra` Governance/Proofs/Governance.lean:295-347 (53 L, largest) → `finalize_eval_extra` / `veto_eval_extra` Governance/Proofs/Governance.lean: same as `finalize_outcome` / `veto_outcome` (A22), one lemma over the flag offset
- **Single home:** one `escrow_step_facts` over the TransferChecked direction; one `record_init_step_facts`
- **Change:** prove the shared prefix (parse, realm / escrow checks, PDA) once; `finalize_outcome` / `veto_outcome` Governance/Proofs/Helpers.lean:453-495 become one lemma over the flag offset; `unlockPrefix_runs` Verify/PromiseGovIncRewardFwd.lean:62-165 imports Governance/Proofs/GovernanceUnlockFwd.lean:100-218
- **Depends on:** P-SPLFWD adoption (#22 pinned) would replace most of the TransferChecked half

### DUP-30 Matchers proofs: FootKit tactics copied into Verify, and op twins

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `E4` (exact, 33 dup lines): `lean:109` Matchers/Proofs/FootKit.lean:109-141 (33 L, largest); `lean:121` Verify/PromiseCompanionFootprints.lean:121-153 (33 L, 33 identical)
  - `A5` (alpha, 20 dup lines): `lean:272` Matchers/Proofs/LimitMatcherFillSvm.lean:272-281 (10 L, largest); `lean:127` Matchers/Proofs/OracleAmmMatcherQuoteSvm.lean:127-136 (10 L, 6 identical); `lean:413` Matchers/Proofs/OracleAmmMatcherQuoteSvm.lean:413-422 (10 L, 6 identical)
  - `F12` (fuzzy, 112 dup lines): `matcherInitPinsAuthorityAndFrame_proved` Matchers/Proofs/Matcher.lean:20-274 (255 L, largest); `matcherUpdateAuthAndImmutableAllowlist_proved` Matchers/Proofs/Matcher.lean:276-435 (160 L, 112 identical)
  - `F14` (fuzzy, 106 dup lines): `requestExit_svm` Matchers/Proofs/OracleAmmMatcherSvm.lean:514-733 (220 L, largest); `cancelExit_svm` Matchers/Proofs/OracleAmmMatcherSvm.lean:735-888 (154 L, 106 identical)
  - `F17` (fuzzy, 100 dup lines): `limitCancelAuthClearsAndFrame_proved` Matchers/Proofs/LimitMatcher.lean:20-266 (247 L, largest); `limitPlaceOrderAuthValidationAndFrame_proved` Matchers/Proofs/LimitMatcherCore.lean:342-528 (187 L, 100 identical)
  - `F26` (fuzzy, 74 dup lines): `slot_writeU8_oco_inv` Matchers/Proofs/LimitMatcherFillBooks.lean:454-524 (71 L, 42 identical); `slot_writeU64_lastFill_inv` Matchers/Proofs/LimitMatcherFillBooks.lean:526-592 (67 L, 32 identical); `slot_writeU8_latch_inv` Matchers/Proofs/LimitMatcherFillBooks.lean:594-678 (85 L, largest)
  - `F47` (fuzzy, 46 dup lines): `peel_red_buy_exec` Matchers/Proofs/OracleAmmQuote.lean:569-633 (65 L, largest); `peel_red_sell_exec` Matchers/Proofs/OracleAmmQuote.lean:635-699 (65 L, 46 identical)
  - `F70` (fuzzy, 34 dup lines): `initPart3` Matchers/Proofs/OracleAmmMatcherNVKit.lean:882-919 (38 L, largest); `initPart3Pre` Matchers/Proofs/OracleAmmMatcherNVKit.lean:921-958 (38 L, 34 identical)
  - `F83` (fuzzy, 27 dup lines): `initPart4` Matchers/Proofs/OracleAmmMatcherNVKit.lean:820-849 (30 L, largest); `initPart4Pre` Matchers/Proofs/OracleAmmMatcherNVKit.lean:851-880 (30 L, 27 identical)
  - `F87` (fuzzy, 26 dup lines): `writeU32_mem_outside'` Matchers/Proofs/FootKit.lean:161-190 (30 L, 26 identical); `writeU32_mem_outside` Matchers/Proofs/MatcherSvm.lean:265-295 (31 L, largest)
  - `F90` (fuzzy, 25 dup lines): `slot_dataPtr_noWrap` Matchers/Proofs/LimitMatcherCore.lean:530-564 (35 L, 25 identical); `ammSlot_dataPtr_noWrap` Matchers/Proofs/OracleAmmQuoteTx.lean:17-57 (41 L, largest)
  - `A23` (alpha, 21 dup lines): `amm_pres_u32` Matchers/Proofs/OracleAmmMatcherInitQuote.lean:59-79 (21 L, largest); `amm_pres_u64` Matchers/Proofs/OracleAmmMatcherInitQuote.lean:81-101 (21 L, 13 identical)
  - `A34` (alpha, 16 dup lines): `lFillBNV` Matchers/Proofs/LimitMatcherNV.lean:69-76 (8 L, largest); `aQuoteIncB` Matchers/Proofs/OracleAmmQuoteNV.lean:33-40 (8 L, 5 identical); `aQuoteRedB` Matchers/Proofs/OracleAmmQuoteNV.lean:42-49 (8 L, 5 identical)
  - `F33` (fuzzy, 41 dup lines): `lean:902` Matchers/Proofs/LimitMatcherFillLoop.lean:902-924 (23 L, 14 identical); `lean:939` Matchers/Proofs/LimitMatcherFillLoop.lean:939-966 (28 L, largest); `lean:253` Matchers/Proofs/LimitMatcherFillSvm.lean:253-269 (17 L, 9 identical); `lean:108` Matchers/Proofs/OracleAmmMatcherQuoteSvm.lean:108-124 (17 L, 9 identical); `lean:394` Matchers/Proofs/OracleAmmMatcherQuoteSvm.lean:394-410 (17 L, 9 identical) → tactic macro copies: keep FootKit.lean, the LimitMatcherFill* / OracleAmmMatcherQuoteSvm copies `open` it
  - `F84` (fuzzy, 26 dup lines): `mkBundle2` Matchers/Proofs/Common.lean:476-490 (15 L, 11 identical); `mkBundle3` Matchers/Proofs/Common.lean:492-510 (19 L, 15 identical); `mkBundle4` Matchers/Proofs/Common.lean:512-534 (23 L, largest) → one `mkBundle (n)` over a slot list instead of `mkBundle2/3/4` (Matchers/Proofs/Common.lean:476-534)
  - `F161` (fuzzy, 13 dup lines): `sPre_readU32_data` Matchers/Proofs/Common.lean:391-417 (27 L, largest); `sPre_readU64_data` Matchers/Proofs/Common.lean:419-433 (15 L, 7 identical); `sPre_readPubkey_data` Matchers/Proofs/Common.lean:435-453 (19 L, 6 identical) → one width-parametric `sPre_readData` (u32 / u64 / pubkey) via L-BYTES
  - `F183` (fuzzy, 11 dup lines): `limit_dispatch_eq` Matchers/Proofs/LimitMatcherSvm.lean:21-41 (21 L, 5 identical); `matcher_dispatch_eq` Matchers/Proofs/MatcherSvm.lean:24-42 (19 L, 6 identical); `oracleAmm_dispatch_eq` Matchers/Proofs/OracleAmmMatcherSvm.lean:22-43 (22 L, largest) → the three `*_dispatch_eq` (Limit / base / OracleAmm `*Svm.lean`) are the `op2_dispatch` prefix lemma named in the change
  - (clusters F114: every copy already counted in an earlier cluster; each decl is counted once)
  - FootKit tactic macros Matchers/Proofs/FootKit.lean:58-141 = Verify/PromiseCompanionFootprints.lean:51-153 (exact E4 33, E14 18, E31 12, E38 10)
  - callee contract (e9019d9): `matcher_dispatch_svm_spec` Matchers/Proofs/MatcherCalleeContract.lean:369, `limitMatcher_…` :625, `oracleAmm_…` :784 share one dispatch prefix; MatcherCalleeContract.lean is 943 raw lines; `cpi_of_dispatch` / `*_dispatch_svm_spec` are referenced only from Matchers/Audit/Common.lean, MatcherCalleeContract.lean and MatchersAll.lean (grep -rlw at a3360a7, after 31dc18b): no Core / Verify consumer
- **Single home:** Matchers/Proofs/FootKit.lean (Verify imports it); one `op2_dispatch` prefix lemma
- **Change:** delete the PromiseCompanionFootprints macro copies; prove the 3 `*_dispatch_svm_spec` from one prefix lemma; either give `MatcherDispatchSvmSpec` a `Post` the Core side consumes or delete MatcherCalleeContract
- **Supersedes #264 row / review item:** #264 e9019d9 row (≈ −888 unused callee contract); REVIEW-e9019d9 §7

### DUP-31 Six-program companion steps: the same CoreRely / footprint lemma per op

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `A0` (alpha, 78 dup lines): `oracleAdapter_op0_coreRely` Verify/Promise6ProgCompanionSteps.lean:226-231 (6 L, largest); `ewmaOracle_op0_coreRely` Verify/Promise6ProgCompanionSteps.lean:264-269 (6 L, 3 identical); `ewmaOracle_op2_coreRely` Verify/Promise6ProgCompanionSteps.lean:272-277 (6 L, 3 identical); `insurance_op5_coreRely` Verify/Promise6ProgCompanionSteps.lean:300-305 (6 L, 3 identical); `insurance_op4_coreRely` Verify/Promise6ProgCompanionSteps.lean:368-373 (6 L, 3 identical); `vault_op6_coreRely` Verify/Promise6ProgCompanionSteps.lean:424-429 (6 L, 3 identical); `reward_op0_coreRely` Verify/Promise6ProgCompanionSteps.lean:450-455 (6 L, 3 identical); `vault_op5_coreRely` Verify/Promise6ProgCompanionSteps.lean:728-733 (6 L, 3 identical); `gov_op5_coreRely` Verify/Promise6ProgGovIncExtra.lean:352-357 (6 L, 3 identical); `gov_op10_coreRely` Verify/Promise6ProgGovIncExtra.lean:422-427 (6 L, 3 identical); `gov_op0_coreRely` Verify/Promise6ProgGovIncSteps.lean:379-384 (6 L, 3 identical); `gov_op3_coreRely` Verify/Promise6ProgGovIncSteps.lean:434-439 (6 L, 3 identical); `gov_op4_coreRely` Verify/Promise6ProgGovIncSteps.lean:514-519 (6 L, 3 identical); `inc_op1_coreRely` Verify/Promise6ProgGovIncSteps.lean:580-585 (6 L, 3 identical)
  - `F13` (fuzzy, 107 dup lines): `oracleAdapter_nonCpi_coreRely` Verify/Promise6ProgCompanionCpi.lean:68-93 (26 L, 13 identical); `ewmaOracle_nonCpi_coreRely` Verify/Promise6ProgCompanionCpi.lean:96-127 (32 L, 14 identical); `insurance_nonCpi_coreRely` Verify/Promise6ProgCompanionCpi.lean:130-167 (38 L, 15 identical); `vault_nonCpi_coreRely` Verify/Promise6ProgCompanionCpi.lean:170-208 (39 L, 24 identical); `reward_nonCpi_coreRely` Verify/Promise6ProgCompanionCpi.lean:211-239 (29 L, 20 identical); `governance_nonCpi_coreRely` Verify/Promise6ProgCompanionCpi.lean:242-299 (58 L, largest); `incentives_nonCpi_coreRely` Verify/Promise6ProgCompanionCpi.lean:302-340 (39 L, 21 identical)
  - `F82` (fuzzy, 27 dup lines): `vault_op6_foot` Verify/Promise6ProgCompanionSteps.lean:376-421 (46 L, 27 identical); `vault_op5_foot` Verify/Promise6ProgCompanionSteps.lean:665-725 (61 L, largest)
  - `A30` (alpha, 16 dup lines): `certified_governanceModule_lock_sound` Verify/TypedCertifiedGovernanceModule.lean:30-34 (5 L, 1 identical); `certified_governanceModule_unlock_sound` Verify/TypedCertifiedGovernanceModule.lean:38-43 (6 L, largest); `certified_governanceModule_castVote_sound` Verify/TypedCertifiedGovernanceModule.lean:47-52 (6 L, 2 identical); `certified_rewardModule_init_sound` Verify/TypedCertifiedRewardModule.lean:29-33 (5 L, 1 identical)
  - `A28` (alpha, 18 dup lines): `certified_limitMatcher_cancel_clears_slot` Verify/TypedCertifiedLimitMatcher.lean:28-36 (9 L, largest); `certified_oracleAdapter_crank_sound` Verify/TypedCertifiedOracleAdapter.lean:24-32 (9 L, 4 identical); `certified_oracleAdapter_init_sound` Verify/TypedCertifiedOracleAdapter.lean:34-42 (9 L, 4 identical)
  - `A10` (alpha, 29 dup lines): `verifyEwoPda_act` Verify/Promise6ProgCompanionSteps.lean:48-76 (29 L, largest); `verifyRewAuthPda_act` Verify/Promise6ProgCompanionSteps.lean:77-105 (29 L, 26 identical)
  - `F108` (fuzzy, 22 dup lines): `gov_op3_foot` Verify/Promise6ProgGovIncSteps.lean:386-432 (47 L, 22 identical); `inc_op1_foot` Verify/Promise6ProgGovIncSteps.lean:523-578 (56 L, largest) → `gov_op3_foot` / `inc_op1_foot`: instances of the generic footprint lemma in the change
  - `F113` (fuzzy, 21 dup lines): `byteArrayReadU64_withdrawIxMin_req` Verify/PromiseCrossProgramAudit.lean:54-88 (35 L, largest); `byteArrayReadU64_withdrawIxMin_min` Verify/PromiseCrossProgramAudit.lean:90-123 (34 L, 21 identical) → `byteArrayReadU64_withdrawIxMin_{req,min}` Verify/PromiseCrossProgramAudit.lean:54-123: one ix-field readback over the offset
  - (clusters F41: every copy already counted in an earlier cluster; each decl is counted once)
- **Single home:** one `companion_op_coreRely (p : Prog) (op)` over the program's footprint table
- **Change:** replace the 14 `*_op*_coreRely` (6 L each) and 7 `*_nonCpi_coreRely` with instances of the generic lemma; the 7 `certified_*` theorems (TypedCertified*) become one macro or lemma; `verifyEwoPda_act` / `verifyRewAuthPda_act` / `verify_parts` become one lemma over a `PdaSpec` (L-PDA `requirePda_eval_ok_iff`)
- **Supersedes #264 row / review item:** new (31dc18b, Verify)

### DUP-32 Pyth / feed vocabulary in 4 places (Oracles Audit, Vault CrossAudit, Verify, Matchers Impl) next to lean-svm DslFeeds

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F52` (fuzzy, 41 dup lines): `AuditMarketSpotReady` Vault/CrossAudit.lean:195-245 (51 L, 41 identical); `MarketSpotReady` Verify/PromiseVaultPayFwd.lean:1397-1455 (59 L, largest)
  - `E9` (exact, 22 dup lines): `auditPythScaleOk` Vault/CrossAudit.lean:148-169 (22 L, largest); `pythScaleOk` Verify/PromiseVaultPayFwd.lean:1369-1390 (22 L, 21 identical)
  - `F111` (fuzzy, 21 dup lines): `scaleU64ToE6_spec` Matchers/Proofs/OracleAmmFeed.lean:100-129 (30 L, 13 identical); `scaleU64ToE6Ceil_spec` Matchers/Proofs/OracleAmmFeed.lean:131-148 (18 L, 8 identical); `scaleU128ToE6_spec` Matchers/Proofs/OracleAmmFeed.lean:150-181 (32 L, largest)
  - (clusters A3: every copy already counted in an earlier cluster; each decl is counted once)
  - `readPythV2` Oracles/Audit/OracleAdapter.lean:113-121, `PythV2View` :102-111, `pythFreshOk` :150-154, `pythValidQuote` :157-163 vs lean-svm `DslFeeds.decodePythV2` svm:LeanSVM/Verify/DslFeeds.lean:270-278, `FeedFreshTimeSkew` :108-111, `PythV2Valid` :365-371 (#25, pinned, 0 Percolator uses)
  - Matchers: `FeedFreshOk` Matchers/Impl/Common.lean:265-302 (38), `decodeFeedQuote` :351-402 (52), `divU128By64Pure` / `CeilPure` :305-316 (mirrors of OracleAdapter.lean:319-334)
  - proof side: Matchers/Proofs/OracleAmmFeed.lean (1,186 raw) re-proves the Pyth binding that Oracles/Proofs/OraclesPyth.lean (767 raw) and EwmaPyth.lean prove
- **Single home:** lean-svm DslFeeds (#25) as the decoder + one Percolator `pythScaleOk` (E6 scale, the part DslFeeds lacks) in Oracles/Audit
- **Change:** Vault CrossAudit `auditPythScaleOk` (Vault/CrossAudit.lean:148-169) and Verify `pythScaleOk` (Verify/PromiseVaultPayFwd.lean:1369-1390) import the Oracles Audit def; Matchers Impl uses it too; OracleAmmFeed reuses OraclesPyth lemmas
- **Depends on:** L-FEEDS (DslFeeds gaps: optional fid pin, E6 scaling, slot max-age)
- **Supersedes #264 row / review item:** #264 e9019d9 (≈ −600 feed decoding) and 47ccb3a (CrossAudit restates Core math ~−100) rows

### DUP-33 AuditChecker copies lean-svm Svm/Checker helpers

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F92` (fuzzy, 24 dup lines): `walkReach` AuditChecker.lean:189-214 (26 L, 24 identical); `walkReach` SVM:LeanSVM/Svm/Checker.lean:320-355 (36 L, largest)
  - `E16` (exact, 16 dup lines): `walkProofReach` AuditChecker.lean:340-355 (16 L, largest); `walkProofReach` SVM:LeanSVM/Svm/Checker.lean:359-374 (16 L, 16 identical)
  - `E35` (exact, 10 dup lines): `rangeOf` AuditChecker.lean:216-225 (10 L, largest); `rangeOf` SVM:LeanSVM/Svm/Checker.lean:376-385 (10 L, 10 identical)
  - `E40` (exact, 8 dup lines): `fmtRatio` AuditChecker.lean:297-304 (8 L, largest); `fmtRatio` SVM:LeanSVM/Svm/Checker.lean:934-941 (8 L, 8 identical)
  - `E57` (exact, 6 dup lines): `collectAndExprs` AuditChecker.lean:239-244 (6 L, largest); `splitAnd` SVM:LeanSVM/Svm/Checker.lean:393-398 (6 L, 4 identical)
  - `E71` (exact, 5 dup lines): `stripForalls` AuditChecker.lean:227-231 (5 L, largest); `stripForalls` SVM:LeanSVM/Svm/Checker.lean:387-391 (5 L, 5 identical)
  - `E72` (exact, 5 dup lines): `hasLeadingForall` AuditChecker.lean:233-237 (5 L, largest); `hasLeadingForall` SVM:LeanSVM/Svm/Checker.lean:873-877 (5 L, 5 identical)
  - `E81` (exact, 4 dup lines): `nameParts` AuditChecker.lean:34-37 (4 L, largest); `nameParts` SVM:LeanSVM/Svm/Checker.lean:30-33 (4 L, 4 identical)
  - `E82` (exact, 4 dup lines): `isPrefixParts` AuditChecker.lean:39-42 (4 L, largest); `isPrefixParts` SVM:LeanSVM/Svm/Checker.lean:35-38 (4 L, 4 identical)
  - `E83` (exact, 4 dup lines): `subDirOf` AuditChecker.lean:44-47 (4 L, largest); `subDirOf` SVM:LeanSVM/Svm/Checker.lean:43-46 (4 L, 4 identical)
  - `E84` (exact, 4 dup lines): `isCoreMod` AuditChecker.lean:49-52 (4 L, largest); `isCoreMod` SVM:LeanSVM/Svm/Checker.lean:48-51 (4 L, 4 identical)
  - `E85` (exact, 4 dup lines): `lastSeg` AuditChecker.lean:289-292 (4 L, largest); `lastSeg` SVM:LeanSVM/Svm/Checker.lean:879-882 (4 L, 4 identical)
  - `E86` (exact, 4 dup lines): `appendNameAfter` AuditChecker.lean:320-323 (4 L, largest); `appendNameAfter` SVM:LeanSVM/Svm/Checker.lean:884-887 (4 L, 4 identical)
- **Single home:** lean-svm `LeanSVM.Svm.Checker` (already a dependency)
- **Change:** import and call the lean-svm functions; keep only the Percolator-specific rule list in AuditChecker.lean
- **Supersedes #264 row / review item:** new

### DUP-34 Reward / Cash SPL proofs re-prove lean-svm SPL lemmas

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**
  - `F5` (fuzzy, 168 dup lines): `tokenTransferChecked_default_spl` Reward/Proofs/RewardBidCore.lean:170-428 (259 L, largest); `tokenTransferCheckedSigned_default_spl` Reward/Proofs/RewardCpiHelpers.lean:241-458 (218 L, 168 identical)
  - `F21` (fuzzy, 85 dup lines): `defaultCpi_spl_auth` Core/Proofs/Cash.lean:62-147 (86 L, largest); `defaultCpi_spl_auth` Reward/Proofs/RewardBidCore.lean:81-166 (86 L, 85 identical)
  - `A13` (alpha, 25 dup lines): `mulDiv64_memStackOr` Reward/Proofs/RewardHelpers.lean:115-139 (25 L, largest); `mulDiv64Ceil_memStackOr` Reward/Proofs/RewardHelpers.lean:141-165 (25 L, 22 identical)
  - `F120` (fuzzy, 20 dup lines): `fwd_getSlot_plain` Reward/Proofs/RewardBidNV.lean:179-207 (29 L, largest); `fwd_getSlot_ok` Reward/Proofs/RewardHelpers.lean:451-478 (28 L, 20 identical)
  - `F121` (fuzzy, 20 dup lines): `claim160_setup` Reward/Proofs/RewardClaimNV.lean:117-138 (22 L, largest); `claim160_setup_nosig` Reward/Proofs/RewardClaimNV.lean:140-161 (22 L, 20 identical)
  - `F32` (fuzzy, 63 dup lines): `tokenTransferCheckedSigned_stackAbove_and_sp` Core/Proofs/LiquidateDslNVMode1FeeAux.lean:12-221 (210 L, largest); `tokenTransferCheckedSigned_general_frame` SVM:LeanSVM/Verify/SplTokenSpecs.lean:1697-1875 (179 L, 63 identical)
  - `F39` (fuzzy, 52 dup lines): `transferInputs_canonical_after` Core/Proofs/Cash.lean:677-745 (69 L, largest); `transferInputs_after` SVM:LeanSVM/Verify/SplExitAuto.lean:68-134 (67 L, 52 identical)
  - `F61` (fuzzy, 37 dup lines): `pv_donation_attack_unprofitable` PercolatorVault.lean:215-299 (82 L, largest); `dead_shares_inflation_bound` SVM:LeanSVM/Verify/SharePoolMath.lean:676-742 (67 L, 37 identical)
  - (clusters A59: every copy already counted in an earlier cluster; each decl is counted once)
  - `roMetas_none_writable'` / `roMetas_none_signer'` Verify/PromiseCoreWaveHandlersTradeMatcher.lean:508-520 copy `roMetas_none_writable` svm:LeanSVM/Verify/DslTrailAndMatcher.lean:557-561 (alpha A59); `Impl.trade6Roles` Core/Impl/TradeDsl.lean:167-170 = svm DslTrailAndMatcherTest.lean:28-31 (shortname S126)
- **Single home:** lean-svm SplTokenSpecs / SplExitAuto / DslSplForward* (the SPL facts) and SharePoolMath (dead-shares bound)
- **Change:** `defaultCpi_spl_auth` (Core/Proofs/Cash.lean:62-147 and Reward/Proofs/RewardBidCore.lean:81-166, 85 of 86 lines identical) moves to one place (Core/Proofs or lean-svm); `tokenTransferChecked*_default_spl` (Reward) and `tokenTransferCheckedSigned_stackAbove_and_sp` (Core/Proofs/LiquidateDslNVMode1FeeAux.lean:12-221) are replaced by the lean-svm `…_general_frame` / #22 forward lemmas; `pv_donation_attack_unprofitable` PercolatorVault.lean:215-299 by `SharePoolMath.dead_shares_inflation_bound`
- **Depends on:** P-SPLFWD adoption (#22 / #34)

### Appendix: same skeleton, different statements (not filed)

- `F40` (fuzzy): `findLegLoop` Core/Kernels.lean:170-192 (23); `findEmptySlotLoop` Core/Kernels.lean:195-213 (19); `checkAllLegsFreshLoop` Core/Kernels.lean:387-416 (30); `checkAllLegsFlatLoop` Core/Kernels.lean:461-481 (21). Kernels `findLegLoop` / `findEmptySlotLoop` / `checkAllLegsFreshLoop` / `checkAllLegsFlatLoop`: four different leg loops, one skeleton -> L-LEGLOOP (and DUP-03 for the search)
- `F63` (fuzzy): `limitInitPinsOwnerDexProgAndFrameNV_proved` Matchers/Proofs/LimitMatcherNV.lean:23-41 (19); `limitPlaceOrderAuthValidationAndFrameNV_proved` Matchers/Proofs/LimitMatcherNV.lean:43-59 (17); `limitCrankTrailingMonotoneAndFreshNV_proved` Matchers/Proofs/LimitMatcherNV.lean:146-164 (19); `matcherInitPinsAuthorityAndFrameNV_proved` Matchers/Proofs/MatcherNV.lean:23-39 (17); `matcherUpdateAuthAndImmutableAllowlistNV_proved` Matchers/Proofs/MatcherNV.lean:41-57 (17). LimitMatcher / Matcher NV theorems for different ops: parallel skeleton -> a generic `OkNV` (REVIEW-76156de)


## Small-dup drafts (one per program)

### DUP-40 Core: 25 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E47` (exact, 7 L): keep `dispatch_op_eq` Core/Proofs/AdminAndOracle.lean:55-61 → replace `dispatch_route_op` Core/Proofs/BufferAndInsSafety.lean:39-45 (7 L)
  - `E48` (exact, 7 L): keep `startWindDown_safe` Core/Proofs/Core.lean:39-45 → replace `layout` Verify/PromiseWindDown.lean:81-87 (7 L)
  - `E60` (exact, 6 L): keep `coreOk_of_dispatch_ok` Core/Proofs/BufferAndInsSafety.lean:79-84 → replace `coreOk_of_ok` Core/Proofs/LedgerNVHelpers.lean:66-71 (6 L)
  - `E87` (exact, 4 L): keep `mktLedgerInv` Core/Audit/Ledger.lean:54-57 → replace `MktGlobalInv` Verify/TypedChainComposition.lean:185-188 (4 L)
  - `E88` (exact, 4 L): keep `runAdminEntry` Core/Abi/AdminAndOracle.lean:21-24 → replace `runVaultIx` Core/Abi/BufferAndIns.lean:46-49 (4 L)
  - `E89` (exact, 4 L): keep `withFrame_empty_eq` Core/Proofs/BufferAndInsSafety.lean:118-121 → replace `withFrame_empty_eq` Core/Proofs/Withdraw.lean:52-55 (4 L)
  - `E90` (exact, 4 L): keep `u64_ofNat_small` Core/Proofs/Withdraw.lean:414-417 → replace `u64_ofNat_small` Core/Proofs/WithdrawNV.lean:24-27 (4 L)
  - `E97` (exact, 3 L): keep `oracleFundingCap` Core/Audit/AdminAndOracle.lean:48-50 → replace `fundingLimit` Verify/AbstractSimpleSpecs.lean:2178-2180 (3 L)
  - `A61` (alpha, 11 L): `DepositBufferBooksAndSolvency` Core/Audit/BufferAndIns.lean:49-59 (11 L); `DepositInsuranceBooksAndSolvency` Core/Audit/Cash.lean:30-40 (11 L) → one decl parametric in `IxOp.depositBuffer / IxOp.depositInsurance`, `m0.buffer.toNat / m0.insurance.toNat`, `d0.totalBuffer.toNat / d0.totalInsurance.toNat`, `totalBuffer / totalInsurance` (+2 more)
  - `A62` (alpha, names differ only by namespace qualification, 11 L): keep `clearMatcher_bounded` Core/Proofs/Core.lean:67-77 → replace `clearMatcher_bounded` Verify/AbstractSimpleSpecs.lean:794-804 (11 L)
  - `A63` (alpha, names differ only by namespace qualification, 11 L): keep `bindMatcher_bounded` Core/Proofs/Core.lean:79-89 → replace `bindMatcher_bounded` Verify/AbstractSimpleSpecs.lean:806-816 (11 L)
  - `A69` (alpha, 10 L): `WithdrawInsuranceBooksAndAuth` Core/Audit/BufferAndIns.lean:31-40 (10 L); `WithdrawBufferBooksAndAuth` Core/Audit/BufferAndIns.lean:68-77 (10 L) → one decl parametric in `IxOp.withdrawBuffer / IxOp.withdrawInsurance`, `m0.bufferAuth / m0.insuranceAuth`, `m0.buffer / m0.insurance`, `d0.totalBuffer / d0.totalInsurance` (+2 more)
  - `A70` (alpha, 10 L): `op9_dispatch_ok` Core/Proofs/BufferAndIns.lean:362-371 (10 L); `op25_dispatch_ok` Core/Proofs/BufferAndIns.lean:373-382 (10 L) → one decl parametric in `wBufMetas / wInsMetas`, `withdrawBufferIx / withdrawInsuranceIx`, `op25_localSetup / op9_localSetup`, `0 / 1`
  - `A71` (alpha, 10 L): `reject_of_no_ok` Core/Proofs/BufferAndInsSafety.lean:98-107 (10 L); `coreFail_of_no_ok` Core/Proofs/WindDown.lean:58-67 (10 L) → one decl parametric in `hFail / hNo`, `h / hRes`
  - `A72` (alpha, 10 L): `coreOk_true_iff_op12` Core/Proofs/LiquidateDslHelpers.lean:63-72 (10 L); `coreOk_true_iff` Core/Proofs/TradeAndLiqHelpers.lean:169-179 (11 L) → one decl parametric in `post / sPost`
  - `A73` (alpha, 10 L): `legAt_active_eq` Core/Proofs/SimpleOpsDsl.lean:465-474 (10 L); `legAt_side_eq` Core/Proofs/SimpleOpsDsl.lean:476-485 (10 L) → one decl parametric in `active / side`, `Leg.activeOff / Leg.sideOff`, `Leg.activeOff.toNat / Leg.sideOff.toNat`
  - `A85` (alpha, 9 L): `dispatch_op6_eq` Core/Proofs/Cash.lean:38-46 (9 L); `dispatch_op8_eq` Core/Proofs/Cash.lean:48-56 (9 L) → one decl parametric in `IxOp.depositCollateral / IxOp.depositInsurance`, `handleDepositCollateral / handleDepositInsurance`
  - `A86` (alpha, 9 L): `clearMatcher_safe` Core/Proofs/Core.lean:47-55 (9 L); `bindMatcher_safe` Core/Proofs/Core.lean:57-65 (9 L) → one decl parametric in `bindMatcherHandler.toUpdateEv.Safe / clearMatcherHandler.toUpdateEv.Safe`, `bindMatcherHandler.safe / clearMatcherHandler.safe`, `bindMatcherHandler / clearMatcherHandler`
  - `A111` (alpha, 7 L): `dispatch_op24_eq` Core/Proofs/BufferAndInsSafety.lean:55-61 (7 L); `dispatch_op21_eq` Core/Proofs/BufferAndInsSafety.lean:71-77 (7 L) → one decl parametric in `IxOp.claimReward / IxOp.depositBuffer`, `handleClaimReward / handleDepositBuffer`
  - `A122` (alpha, 6 L): `read_dex_pre` Core/Proofs/LiquidateDslHelpers.lean:154-159 (6 L); `read_mkt_pre` Core/Proofs/LiquidateDslHelpers.lean:161-166 (6 L) → one decl parametric in `0 / 1`, `Dex.size.toNat / Market.size.toNat`, `Dex.read / Market.read`, `Dex.readBytes / Market.readBytes` (+1 more)
  - `A123` (alpha, 6 L): `twmCpiInfo_meta` Core/Proofs/TradeMatcherCpiNV.lean:884-889 (6 L); `twmCpiM_meta` Core/Proofs/TradeMatcherCpiNV.lean:891-896 (6 L) → one decl parametric in `twmCpiInfo / twmCpiM`
  - `A138` (alpha, 5 L): `sideCloseCap` Core/Kernels.lean:252-256 (5 L); `sideEffQty` Core/Kernels.lean:259-263 (5 L) → one decl parametric in `effQtyCeil / legCloseCap`
  - `A139` (alpha, 5 L): `runDepositCollateral` Core/Abi/Core.lean:130-134 (5 L); `runDepositInsurance` Core/Abi/Core.lean:136-140 (5 L) → one decl parametric in `depositCollateralMetas / depositInsuranceMetas`, `abiWMktKey / abiWPflKey`, `depositCollateralIx / depositInsuranceIx`
  - `A140` (alpha, 5 L): `withdrawInsuranceBooksAndAuthNV_proved` Core/Proofs/BufferAndIns.lean:803-807 (5 L); `withdrawBufferBooksAndAuthNV_proved` Core/Proofs/BufferAndIns.lean:919-923 (5 L) → one decl parametric in `WithdrawBufferBooksAndAuthNV / WithdrawInsuranceBooksAndAuthNV`, `mk_wBuf_nv / mk_wIns_nv`, `op25_localSetup / op9_localSetup`, `wBufMetas / wInsMetas` (+1 more)
  - `A141` (alpha, 5 L): `liq1_sf3_full` Core/Proofs/LiquidateDslNVFix.lean:240-244 (5 L); `liq1_sf3_part` Core/Proofs/LiquidateDslNVFix.lean:274-278 (5 L) → one decl parametric in `2 / 500`, `_000 / _000_000`

### DUP-41 Vault: 13 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E13` (exact, 18 L): keep `localContract_apply_other` Vault/Proofs/VaultExitFwd.lean:383-400 → replace `localContract_apply_other` Vault/Proofs/VaultWitness248.lean:77-94 (18 L)
  - `E51` (exact, 7 L): keep `byteArrayRead_ofFn` Vault/Proofs/VaultWitness248.lean:648-654 → replace `byteArrayRead_ofFn` Verify/PromiseVaultPayFwd.lean:1180-1186 (7 L)
  - `A46` (alpha, 13 L): `openDelayedChain1` Vault/Abi/Vault.lean:475-487 (13 L); `openDelayedChain2` Vault/Abi/Vault.lean:489-501 (13 L) → one decl parametric in `32 / 42`
  - `A55` (alpha, 12 L): `keyIsSpl_run` Vault/Proofs/VaultCpiWithdraw.lean:483-494 (12 L); `keyIs2022_run` Vault/Proofs/VaultCpiWithdraw.lean:496-507 (12 L) → one decl parametric in `LeanSVM.Token2022.keyIsSplToken / LeanSVM.Token2022.keyIsToken2022`, `splToken2022ProgId / splTokenProgId`
  - `A89` (alpha, 9 L): `requestVaultAmmExitGuardAndIsolationNV_proved` Vault/Proofs/Vault.lean:1629-1637 (9 L); `cancelVaultAmmExitRequiresZeroPendingNV_proved` Vault/Proofs/Vault.lean:1668-1676 (9 L) → one decl parametric in `CancelVaultAmmExitRequiresZeroPendingNV / RequestVaultAmmExitGuardAndIsolationNV`, `witAmmCan_ok / witAmmReq_ok`, `cancelVaultAmmExitRequiresZeroPending_proved / requestVaultAmmExitGuardAndIsolation_proved`, `witAmmShortfallChain / witAmmZeroChain` (+3 more)
  - `A90` (alpha, 9 L): `foVaultRead` Vault/Proofs/VaultExitFwdNV.lean:297-305 (9 L); `op9VaultRead` Vault/Proofs/VaultExitFwdNV.lean:971-979 (9 L) → one decl parametric in `foVaultA.data / op9VaultA.data`, `100000 / 200000`, `foVaultFields / op9VaultFields`
  - `A100` (alpha, names differ only by namespace qualification, 8 L): keep `words_apply_eq_of_at` Vault/Proofs/VaultExitFwd.lean:489-497 → replace `words_apply_eq_at` Vault/Proofs/VaultSettlePre.lean:1311-1318 (8 L)
  - `A101` (alpha, 8 L): `foVaultFields` Vault/Proofs/VaultExitFwdNV.lean:174-181 (8 L); `op9VaultFields` Vault/Proofs/VaultExitFwdNV.lean:926-933 (8 L) → one decl parametric in `100000 / 200000`
  - `A102` (alpha, 8 L): `foRecRead` Vault/Proofs/VaultExitFwdNV.lean:307-314 (8 L); `op9RecRead` Vault/Proofs/VaultExitFwdNV.lean:981-988 (8 L) → one decl parametric in `foRecA.data / op9RecA.data`, `100000 / 500000`, `100000 / 200000`, `105000 / 200000` (+1 more)
  - `A124` (alpha, 6 L): `ixLen_toNat_eq` Vault/Proofs/Vault.lean:124-129 (6 L); `msLen_toNat_eq` Vault/Proofs/Vault.lean:131-136 (6 L) → one decl parametric in `ix.size / ms.length`, `hC / hP`, `S.count / S.packet`
  - `A125` (alpha, 6 L): `msLen_toNat_eq` Vault/Proofs/VaultCpiWithdraw.lean:35-40 (6 L); `ixLen_toNat_eq` Vault/Proofs/VaultCpiWithdraw.lean:42-47 (6 L) → one decl parametric in `ix.size / ms.length`, `hC / hP`, `S.count / S.packet`
  - `A126` (alpha, 6 L): `foRecFields` Vault/Proofs/VaultExitFwdNV.lean:183-188 (6 L); `op9RecFields` Vault/Proofs/VaultExitFwdNV.lean:935-940 (6 L) → one decl parametric in `100000 / 500000`, `100000 / 200000`, `105000 / 200000`
  - `A127` (alpha, 6 L): `patch_u32_lt` Vault/Proofs/VaultWitnessMatured.lean:51-56 (6 L); `patch_pubkey_lt` Vault/Proofs/VaultWitnessMatured.lean:64-69 (6 L) → one decl parametric in `32 / 4`, `byteArrayReadPubkey / byteArrayReadU32`, `patch_byte_lt / patch_u64_lt`

### DUP-42 Insurance: 8 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E26` (exact, 13 L): keep `InsReceiptView` Insurance/Audit/Insurance.lean:59-71 → replace `InsReceipt` Verify/InsuranceContract.lean:12-24 (13 L)
  - `E75` (exact, 5 L): keep `floorMulDivNat_eq` Insurance/Proofs/Insurance.lean:76-81 → replace `wd_floorMulDiv_eq` Insurance/Proofs/InsuranceWithdraw.lean:85-89 (5 L)
  - `E92` (exact, 4 L): keep `runEntry` Insurance/Abi/Insurance.lean:139-142 → replace `runEntry` Insurance/Abi/InsuranceCpi.lean:129-132 (4 L)
  - `E93` (exact, 4 L): keep `sWithCpi_ixLt64` Insurance/Proofs/InsuranceDeposit.lean:37-40 → replace `wd_ixLt64` Insurance/Proofs/InsuranceWithdraw.lean:40-43 (4 L)
  - `A57` (alpha, 12 L): `cpiWithdrawCooldownChain` Insurance/Abi/InsuranceCpi.lean:150-161 (12 L); `cpiWithdrawDelayChain` Insurance/Abi/InsuranceCpi.lean:164-175 (12 L) → one decl parametric in `0 / 200`, `0 / 100`
  - `A78` (alpha, 10 L): `wdFixture_pda` Insurance/Proofs/InsuranceExitNV.lean:204-213 (10 L); `del_pda` Insurance/Proofs/InsuranceExitNV.lean:437-446 (10 L) → one decl parametric in `cpiDelayedChain.acctOrEmpty / cpiWithdrawFrontedChain.acctOrEmpty`, `insInstantPoolKey / insPoolKey`, `del_pool_acct / wd_pool_acct`
  - `A105` (alpha, 8 L): `witnessPoolByte` Verify/InsuranceContract.lean:563-570 (8 L); `witnessRecByte` Verify/InsuranceContract.lean:572-579 (8 L) → one decl parametric in `136 / 168`, `MAGIC_INS_POOL / MAGIC_INS_RECPT`, `16 / 8`
  - `A128` (alpha, 6 L): `wd_patch_u32_disj` Insurance/Proofs/InsuranceWithdraw.lean:173-178 (6 L); `wd_patch_pk_disj` Insurance/Proofs/InsuranceWithdraw.lean:186-191 (6 L) → one decl parametric in `32 / 4`, `byteArrayReadPubkey / byteArrayReadU32`, `wd_patch_byte_disj / wd_patch_u64_disj`

### DUP-43 Reward: 3 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E106` (exact, 3 L): keep `initRewardIx` Reward/Audit/RewardInitBid.lean:49-51 → replace `initRewardIxAbi` Reward/Abi/Reward.lean:110-112 (3 L)
  - `A58` (alpha, 12 L): `settleEmpty150_setup` Reward/Proofs/RewardSettle.lean:518-529 (12 L); `settleEmpty149_setup` Reward/Proofs/RewardSettle.lean:531-542 (12 L) → one decl parametric in `settleChain149 / settleChain150`
  - `A136` (alpha, 6 L): `init_bounds_good` Reward/Proofs/RewardInit.lean:648-653 (6 L); `init_bounds_bad` Reward/Proofs/RewardInit.lean:655-660 (6 L) → one decl parametric in `initIxBadPda / initIxGood`

### DUP-44 Governance: 4 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E69` (exact, 6 L): keep `except_check_ok_g` Governance/Proofs/Governance.lean:61-66 → replace `except_check_ok` Governance/Proofs/Helpers.lean:523-528 (6 L)
  - `E77` (exact, 5 L): keep `strictMajority_iff_nat` Governance/Proofs/Helpers.lean:499-503 → replace `strictMajority_iff` Verify/AbstractGovernanceSpecsCore.lean:18-22 (5 L)
  - `E102` (exact, 3 L): keep `sumN` SVM:LeanSVM/Verify/ChainLegSum.lean:17-19 → replace `sumTo` Verify/AbstractGovernanceSpecsCore.lean:7-9 (3 L)
  - `A107` (alpha, 8 L): `dispatch_eq_op5` Governance/Proofs/Helpers.lean:418-425 (8 L); `dispatch_eq_op10` Governance/Proofs/Helpers.lean:427-434 (8 L) → one decl parametric in `10 / 5`, `finalizeProposalHandler.entry / vetoProposalHandler.entry`, `handleFinalizeProposal / handleVetoProposal`, `handleFinalizeProposal_eq / handleVetoProposal_eq`

### DUP-45 Incentives: 4 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E101` (exact, 3 L): keep `writesOnly_mono_op4` Incentives/Proofs/IncentivesEpochInvOp4.lean:55-57 → replace `writesOnly_mono_op68` Incentives/Proofs/IncentivesEpochInvOp68.lean:56-58 (3 L)
  - `A103` (alpha, 8 L): `op8_kind0_nv_proved` Incentives/Proofs/IncentivesAdminArmsNV.lean:165-172 (8 L); `op8_kind1_nv_proved` Incentives/Proofs/IncentivesAdminArmsNV.lean:222-229 (8 L) → one decl parametric in `Op8VetoPendingKind0NV / Op8VetoPendingKind1NV`, `op8_kind0_of_ok / op8_kind1_of_ok`, `cOp8Kind0 / cOp8Kind1`
  - `A104` (alpha, 8 L): `slot_readU32_eq` Incentives/Proofs/IncentivesHelpers.lean:290-297 (8 L); `slot_readU64_eq` Incentives/Proofs/IncentivesHelpers.lean:299-306 (8 L) → one decl parametric in `4 / 8`, `readU32 / readU64`, `byteArrayReadU32 / byteArrayReadU64`, `serializeTx_slot_readU32 / serializeTx_slot_readU64`
  - `A117` (alpha, 7 L): `op4_kind1_nv_proved` Incentives/Proofs/IncentivesAdminArmsNV.lean:108-114 (7 L); `op4_kind0_nv_proved` Incentives/Proofs/IncentivesLiveCap.lean:204-210 (7 L) → one decl parametric in `Op4ApplyGovProposalKind0NV / Op4ApplyGovProposalKind1NV`, `op4_kind0_of_ok / op4_kind1_of_ok`, `cOp4Kind0 / cOp4Kind1`, `arms_live_of_list / live_of_list`

### DUP-46 Oracles: 23 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E49` (exact, 7 L): keep `ewo_step_ok_of_succeeded` Oracles/Proofs/EwmaOracleNV.lean:22-28 → replace `step_ok_of_succeeded` Oracles/Proofs/OracleAdapterNV.lean:18-24 (7 L)
  - `E62` (exact, 6 L): keep `solanaM_ite_bind` Oracles/Proofs/OracleAdapterCrank.lean:255-260 → replace `oa_ite_bind` Oracles/Proofs/OracleAdapterCrankPost.lean:563-568 (6 L)
  - `E74` (exact, 5 L): keep `EwoReachFin` Oracles/Proofs/EwmaOracleInitHelper.lean:151-156 → replace `ReachFin` Oracles/Proofs/OracleAdapterInit.lean:167-171 (5 L)
  - `E91` (exact, 4 L): keep `EwoWritesInSpan` Oracles/Proofs/EwmaOracleInitHelper.lean:24-27 → replace `WritesInSpan` Oracles/Proofs/OracleAdapterInit.lean:17-20 (4 L)
  - `A44` (alpha, 13 L): `ewo_finB1a_reads` Oracles/Proofs/EwmaOracleInitHelper.lean:364-376 (13 L); `ewo_finB1b_reads` Oracles/Proofs/EwmaOracleInitHelper.lean:378-390 (13 L) → one decl parametric in `maxFeedAge / minSettlePrice`, `maxConfBps / maxSettlePrice`, `markHorizonSlots / settleMaxAge`, `expirySlot / settleMaxConfBps` (+8 more)
  - `A45` (alpha, 13 L): `ix_readU16` Oracles/Proofs/OracleAdapterCommon.lean:96-108 (13 L); `ix_readU64` Oracles/Proofs/OracleAdapterCommon.lean:131-143 (13 L) → one decl parametric in `2 / 8`, `readU16 / readU64`, `byteArrayReadU16 / byteArrayReadU64`, `e1 / e4` (+3 more)
  - `A50` (alpha, 12 L): `storeU32` Oracles/Proofs/EwmaOracleInitHelper.lean:98-109 (12 L); `storeU32` Oracles/Proofs/OracleAdapterInit.lean:110-122 (13 L) → one decl parametric in `EwoWritesInSpan.storeU32 / WritesInSpan.storeU32`, `EwoWritesInSpan / WritesInSpan`, `ewo_wspan_to_inSpanNat / wspan_to_inSpanNat`
  - `A51` (alpha, 12 L): `storeU64` Oracles/Proofs/EwmaOracleInitHelper.lean:111-122 (12 L); `storeU64` Oracles/Proofs/OracleAdapterInit.lean:124-136 (13 L) → one decl parametric in `EwoWritesInSpan.storeU64 / WritesInSpan.storeU64`, `EwoWritesInSpan / WritesInSpan`, `ewo_wspan_to_inSpanNat / wspan_to_inSpanNat`
  - `A74` (alpha, 10 L): `ewoCrankLiveBounds` Oracles/Proofs/EwmaOracleNV.lean:89-99 (11 L); `oaCrankGoodBounds` Oracles/Proofs/OracleAdapterNV.lean:80-89 (10 L) → one decl parametric in `ewoCrankLiveChain / oaCrankGoodChain`, `ewoCrankMetas / oaCrankMetas`, `crankAdapterMetas / crankEwmaMetas`
  - `A75` (alpha, 10 L): `ewmaUnknownOpRejectsNV_proved` Oracles/Proofs/EwmaOracleNV.lean:212-221 (10 L); `adapterUnknownOpRejectsNV_proved` Oracles/Proofs/OracleAdapterNV.lean:135-144 (10 L) → one decl parametric in `AdapterUnknownOpRejectsNV / EwmaUnknownOpRejectsNV`, `ewoCrankLive_ok / oaCrankGood_ok`, `2 / 3`, `adapterUnknownOpRejects_proved / ewmaUnknownOpRejects_proved` (+5 more)
  - `A76` (alpha, 10 L): `ewoCrankLive_of_chain` Oracles/Proofs/EwmaPythNV.lean:124-133 (10 L); `oaCrankLive_of_chain` Oracles/Proofs/OraclesPythNV.lean:88-97 (10 L) → one decl parametric in `hAdp / hCfg`, `ewoCfgKey / oaAdpKey`, `ewoMktKey / oaMktKey`, `AdapterLive / EwmaLive` (+2 more)
  - `A77` (alpha, 10 L): `ewoPythLoaded_exec` Oracles/Proofs/EwmaPythNV.lean:159-168 (10 L); `ewoAfterHours_exec` Oracles/Proofs/EwmaPythNV.lean:297-306 (10 L) → one decl parametric in `ewoAfterHoursChain / ewoPythLoadedChain`, `ewoAfterHoursChain.acctOrEmpty / ewoPythLoadedChain.acctOrEmpty`
  - `A79` (alpha, names differ only by namespace qualification, 10 L): keep `scalar_bind_ok` Verify/AbstractSimpleSpecs.lean:2216-2225 → replace `scalar_bind_ok` Verify/TypedOracleAdapterSpecs.lean:62-71 (10 L)
  - `A80` (alpha, names differ only by namespace qualification, 10 L): keep `cond_eval_ok` Verify/AbstractSimpleSpecs.lean:2244-2253 → replace `cond_eval_ok` Verify/TypedOracleAdapterSpecs.lean:87-96 (10 L)
  - `A87` (alpha, 9 L): `bind` Oracles/Proofs/EwmaOracleInitHelper.lean:35-43 (9 L); `bind` Oracles/Proofs/OracleAdapterInit.lean:36-44 (9 L) → one decl parametric in `EwoWritesInSpan.bind / WritesInSpan.bind`, `EwoWritesInSpan / WritesInSpan`, `hFr1 / hM1`, `hFr2 / hM2`
  - `A88` (alpha, 9 L): `bind` Oracles/Proofs/EwmaOracleInitHelper.lean:162-170 (9 L); `bind` Oracles/Proofs/OracleAdapterInit.lean:177-185 (9 L) → one decl parametric in `EwoReachFin.bind / ReachFin.bind`, `EwoWritesInSpan / WritesInSpan`, `EwoReachFin / ReachFin`
  - `A91` (alpha, names differ only by namespace qualification, 9 L): keep `scalar_mulDiv_ok` Verify/AbstractSimpleSpecs.lean:2234-2242 → replace `scalar_mulDiv_ok` Verify/TypedOracleAdapterSpecs.lean:78-86 (9 L)
  - `A113` (alpha, 7 L): `ite` Oracles/Proofs/EwmaOracleInitHelper.lean:45-51 (7 L); `ite` Oracles/Proofs/OracleAdapterInit.lean:46-52 (7 L) → one decl parametric in `EwoWritesInSpan.ite / WritesInSpan.ite`, `EwoWritesInSpan / WritesInSpan`
  - `A114` (alpha, 7 L): `ite` Oracles/Proofs/EwmaOracleInitHelper.lean:172-178 (7 L); `ite` Oracles/Proofs/OracleAdapterInit.lean:187-193 (7 L) → one decl parametric in `EwoReachFin.ite / ReachFin.ite`, `EwoReachFin / ReachFin`
  - `A115` (alpha, 7 L): `ewoInitBoundsSigned` Oracles/Proofs/EwmaOracleNV.lean:30-36 (7 L); `oaInitBoundsSigned` Oracles/Proofs/OracleAdapterNV.lean:26-32 (7 L) → one decl parametric in `ewoInitChain / oaInitChain`, `ewoInitMetas / oaInitMetas`, `ewoCfgKey / oaAdpKey`, `ewoInitIxHappy / oaInitIxHappy` (+1 more)
  - `A129` (alpha, names differ only by namespace qualification, 6 L): keep `scalar_req_ok` Verify/AbstractSimpleSpecs.lean:2227-2232 → replace `scalar_req_ok` Verify/TypedOracleAdapterSpecs.lean:72-77 (6 L)
  - `A142` (alpha, 5 L): `ewo_exec_err_accts` Oracles/Proofs/EwmaOracleCrank.lean:21-25 (5 L); `exec_err_accts` Oracles/Proofs/OracleAdapterCommon.lean:19-23 (5 L) → one decl parametric in `Percolator.EwmaOracle.dispatch / Percolator.OracleAdapter.dispatch`, `adapterOk / ewmaOk`, `runAdapter / runEwma`
  - `A143` (alpha, 5 L): `ewo_cpiFree_parseIxOnly` Oracles/Proofs/EwmaOracleCrank.lean:372-376 (5 L); `cpiFree_parseIxOnly` Oracles/Proofs/OracleAdapterCrank.lean:126-130 (5 L) → one decl parametric in `cpiFree_skipAccounts / ewo_cpiFree_skipAccounts`

### DUP-47 Matchers: 18 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E53` (exact, 7 L): keep `act_mulDivCeil` Matchers/Proofs/FootKit.lean:47-53 → replace `act_mulDivCeil` Verify/PromiseCompanionFootprints.lean:72-78 (7 L)
  - `E55` (exact, 7 L): keep `feed_Foot_q` Matchers/Proofs/OracleAmmMatcherQuoteSvm.lean:56-62 → replace `feed_Foot` Matchers/Proofs/OracleAmmMatcherSvm.lean:166-172 (7 L)
  - `E66` (exact, 6 L): keep `act_mulDiv` Matchers/Proofs/FootKit.lean:40-45 → replace `act_mulDiv` Verify/PromiseCompanionFootprints.lean:65-70 (6 L)
  - `E67` (exact, 6 L): keep `computeTrig_Foot` Matchers/Proofs/LimitMatcherFillSvm.lean:93-98 → replace `computeTrig_Foot` Verify/PromiseCompanionFootprints.lean:325-330 (6 L)
  - `E68` (exact, 6 L): keep `infos_mem_keyPtr` SVM:LeanSVM/Verify/DslTrailAndMatcher.lean:562-567 → replace `infos_mem_keyPtr'` Verify/PromiseCoreWaveHandlersTradeMatcher.lean:522-527 (6 L)
  - `E70` (exact, 6 L): keep `mkLBounds` Matchers/Proofs/LimitMatcherNV.lean:16-21 → replace `mkBounds` Matchers/Proofs/MatcherNV.lean:16-21 (6 L)
  - `E76` (exact, 5 L): keep `lean:284` Matchers/Proofs/LimitMatcherFillSvm.lean:284-288 → replace `lean:816` Verify/AbstractCompanionSuite.lean:816-820 (5 L)
  - `E80` (exact, 5 L): keep `roMetas_none_writable` SVM:LeanSVM/Verify/DslTrailAndMatcher.lean:557-561 → replace `roMetas_none_writable'` Verify/PromiseCoreWaveHandlersTradeMatcher.lean:508-513 (6 L)
  - `E105` (exact, 3 L): keep `lean:104` Matchers/Proofs/FootKit.lean:104-106 → replace `lean:116` Verify/PromiseCompanionFootprints.lean:116-118 (3 L)
  - `E107` (exact, 3 L): keep `writeU8_mem_other'` Matchers/Proofs/FootKit.lean:157-159 → replace `writeU8_mem_other` Matchers/Proofs/MatcherSvm.lean:253-255 (3 L)
  - `A68` (alpha, 11 L): `limitMatcher_cpi_returns_ok` Matchers/Proofs/MatcherCalleeContract.lean:771-781 (11 L); `oracleAmm_cpi_returns_ok` Matchers/Proofs/MatcherCalleeContract.lean:931-941 (11 L) → one decl parametric in `Percolator.LimitMatcher.dispatch / Percolator.OracleAmmMatcher.dispatch`, `limitMatcher_dispatch_svm_spec / oracleAmm_dispatch_svm_spec`
  - `A96` (alpha, 9 L): `LimitRejectsBadAuthOrPausedOrUnknownNV` Matchers/Audit/LimitMatcher.lean:342-350 (9 L); `MatcherRejectsBadAuthOrPausedOrUnknownNV` Matchers/Audit/Matcher.lean:181-189 (9 L) → one decl parametric in `1 / 3`, `limitMatcherOk / matcherOk`, `runLimitMatcher / runMatcher`
  - `A97` (alpha, 9 L): `act_mulDiv_memGe` Matchers/Proofs/LimitMatcherFillLoop.lean:699-707 (9 L); `act_mulDivCeil_memGe` Matchers/Proofs/LimitMatcherFillLoop.lean:709-717 (9 L) → one decl parametric in `Math.mulDiv64 / Math.mulDiv64Ceil`, `act_mulDiv / act_mulDivCeil`
  - `A108` (alpha, 8 L): `bind_mulDivCeil` Matchers/Proofs/LimitMatcherFillLoop.lean:770-777 (8 L); `bind_mulDiv` Matchers/Proofs/LimitMatcherFillLoop.lean:968-975 (8 L) → one decl parametric in `BooksPost.bind_mulDiv / BooksPost.bind_mulDivCeil`, `Math.mulDiv64 / Math.mulDiv64Ceil`, `act_mulDivCeil_memGe / act_mulDiv_memGe`
  - `A119` (alpha, 7 L): `quotePropIx1` Matchers/Abi/Matcher.lean:47-53 (7 L); `quoteAmmIx1` Matchers/Abi/OracleAmmMatcher.lean:145-151 (7 L) → one decl parametric in `rFlags / ramp`
  - `A120` (alpha, 7 L): `ixU16_u64` Matchers/Proofs/Common.lean:619-625 (7 L); `ixU64_u64` Matchers/Proofs/Common.lean:627-633 (7 L) → one decl parametric in `2 / 8`, `readU16 / readU64`, `byteArrayReadU16 / byteArrayReadU64`, `ixU16_of_bounds / ixU64_of_bounds`
  - `A121` (alpha, 7 L): `slotReadback_readU32_u64` Matchers/Proofs/Common.lean:671-677 (7 L); `slotReadback_readU64_u64` Matchers/Proofs/Common.lean:679-685 (7 L) → one decl parametric in `4 / 8`, `byteArrayReadU32 / byteArrayReadU64`, `sPost.readU32 / sPost.readU64`, `slotReadback_readU32 / slotReadback_readU64`
  - `A137` (alpha, 6 L): `sPre_readU32_u64` Matchers/Proofs/Common.lean:642-647 (6 L); `sPre_readU64_u64` Matchers/Proofs/Common.lean:649-654 (6 L) → one decl parametric in `4 / 8`, `b.sPre.readU32 / b.sPre.readU64`, `byteArrayReadU32 / byteArrayReadU64`, `sPre_readU32_data / sPre_readU64_data`

### DUP-48 Verify (cross-program): 33 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E33` (exact, 11 L): keep `vault_op3_withdraw_vaultPfl_strictDataReadSafe` Verify/Simd0460Safety.lean:479-489 → replace `vault_op9_settleMatured_vaultPfl_strictDataReadSafe` Verify/Simd0460Safety.lean:521-531 (11 L)
  - `E52` (exact, 7 L): keep `leg_ptr_eq'` Verify/ClaimResolvedDslSpec.lean:211-217 → replace `leg_ptr_eq2` Verify/ClearDeadLegDslSpec.lean:29-35 (7 L)
  - `E54` (exact, 7 L): keep `pvMargin` Verify/PromiseVaultDelayedExitFwd.lean:291-297 → replace `pvMargin_eq` Verify/PromiseVaultPayFwd.lean:2044-2050 (7 L)
  - `E64` (exact, 6 L): keep `sub64_run_ok` Verify/ClaimResolvedDslSpec.lean:352-357 → replace `sub64_ok` Verify/ClearDeadLegDslSpec.lean:324-329 (6 L)
  - `E65` (exact, 6 L): keep `mkProgSpec` Verify/ClaimResolvedDslSpec.lean:378-383 → replace `mkProgSpec` Verify/ClaimResolvedFwdSpec.lean:29-34 (6 L)
  - `E78` (exact, 5 L): keep `DebitFacts` Verify/AbstractVaultSpecsCollateral.lean:1036-1040 → replace `MarketDebitFacts` Verify/AbstractVaultSpecsFinalize.lean:648-652 (5 L)
  - `E79` (exact, 5 L): keep `DebitGeneral` Verify/AbstractVaultSpecsCollateral.lean:1042-1047 → replace `MarketDebitGeneral` Verify/AbstractVaultSpecsFinalize.lean:653-657 (5 L)
  - `E94` (exact, 4 L): keep `bind_eq` Verify/ClaimResolvedFwdSpec.lean:24-27 → replace `bind_eq` Verify/ClearDeadLegFwdSpec.lean:19-22 (4 L)
  - `E103` (exact, 3 L): keep `query_run_bind` Verify/Promise6ProgCompanionSteps.lean:311-313 → replace `q_run_bind` Verify/Promise6ProgGovIncExtra.lean:141-143 (3 L)
  - `E104` (exact, 3 L): keep `mktAuth` Verify/PromiseCoreWaveHandlersVault.lean:217-220 → replace `mktKeyAuth` Verify/Promise6ProgCompiledRefinement.lean:42-44 (3 L)
  - `A42` (alpha, 14 L): `certifiedTarget_leaf_size_parity` Verify/TypedCertifiedIndex.lean:148-161 (14 L); `certifiedTarget_leaf_digest_parity` Verify/TypedCertifiedIndex.lean:164-177 (14 L) → one decl parametric in `CertifiedTarget.core.expectedDigest / CertifiedTarget.core.expectedSize`, `TypedCertifiedCore.expectedElfSize / TypedCertifiedCore.expectedSha256Hex`, `CertifiedTarget.percolatorVault.expectedDigest / CertifiedTarget.percolatorVault.expectedSize`, `TypedCertifiedPercolatorVault.expectedElfSize / TypedCertifiedPercolatorVault.expectedSha256Hex` (+20 more)
  - `A48` (alpha, 13 L): `entry` Verify/TypedCertifiedIndex.lean:51-63 (13 L); `elfFile` Verify/TypedCertifiedIndex.lean:101-113 (13 L) → one decl parametric in `CertifiedTarget.elfFile / CertifiedTarget.entry`, `Percolator.Core.entrypoint / percolator.so`, `Percolator.PercolatorVault.entrypoint / percolator_vault.so`, `Percolator.InsuranceModule.entrypoint / insurance_module.so` (+9 more)
  - `A64` (alpha, 11 L): `closeLong` Verify/PromiseCoreCranksFwd.lean:321-331 (11 L); `closeShort` Verify/PromiseCoreCranksFwd.lean:332-342 (11 L) → one decl parametric in `M.oiLong / M.oiShort`, `M.rawBasisLong / M.rawBasisShort`, `Market.oiLongOff / Market.oiShortOff`, `Market.rawBasisLongOff / Market.rawBasisShortOff` (+6 more)
  - `A65` (alpha, 11 L): `depositInsurance_growthReserve_invariant` Verify/Simd0460Safety.lean:279-289 (11 L); `depositBuffer_growthReserve_invariant` Verify/Simd0460Safety.lean:291-301 (11 L) → one decl parametric in `depositBufferHandler.read / depositInsuranceHandler.read`, `Market.bufferOff / Market.insuranceOff`, `Dex.totalBufferOff / Dex.totalInsuranceOff`
  - `A66` (alpha, 11 L): `withdrawInsurance_growthReserve_invariant` Verify/Simd0460Safety.lean:303-313 (11 L); `withdrawBuffer_growthReserve_invariant` Verify/Simd0460Safety.lean:315-325 (11 L) → one decl parametric in `withdrawBufferHandler.read / withdrawInsuranceHandler.read`, `Market.bufferAuthOff / Market.insuranceAuthOff`, `Market.bufferOff / Market.insuranceOff`, `Dex.totalBufferOff / Dex.totalInsuranceOff`
  - `A67` (alpha, 11 L): `vault_op4_takeover_feeTok_strictDataReadSafe` Verify/Simd0460Safety.lean:492-502 (11 L); `reward_op2_submitBid_targetEscrow_strictDataReadSafe` Verify/Simd0460Safety.lean:535-545 (11 L) → one decl parametric in `Percolator.PercolatorVault.VErr.feeTokBad / Percolator.RewardModule.RErr.vaultMismatch`
  - `A81` (alpha, 10 L): `witnessDex_ok` Verify/LedgerTraceNonNative.lean:561-570 (10 L); `wDex_ok` Verify/LedgerTraceSplTransferWitness.lean:180-189 (10 L) → one decl parametric in `wDexAcct / witnessDexAcct`, `wMintKey / witnessMint`
  - `A82` (alpha, 10 L): `vault_request_amm_exit_dispatch` Verify/PromiseVaultDelayedExitFwd.lean:1203-1212 (10 L); `vault_cancel_amm_exit_dispatch` Verify/PromiseVaultDelayedExitFwd.lean:1229-1238 (10 L) → one decl parametric in `7 / 8`, `PercolatorVault.cancelAmmExitQuery.eval / PercolatorVault.requestAmmExitQuery.eval`, `3 / 4`, `cancelVaultAmmExit_bounded / requestVaultAmmExit_bounded`
  - `A83` (alpha, 10 L): `open_restLegs` Verify/PromiseVaultPayFwd.lean:9344-9353 (10 L); `flat_restLegs` Verify/PromiseVaultPayFwd.lean:10154-10163 (10 L) → one decl parametric in `flatChain.acctOrEmpty / openChain.acctOrEmpty`, `flat_A5 / open_A5`, `flatPflFields / openPflFields`
  - `A92` (alpha, 9 L): `wVault_ok` Verify/LedgerTraceSplTransferWitness.lean:191-199 (9 L); `wSrc_ok` Verify/LedgerTraceSplTransferWitness.lean:201-209 (9 L) → one decl parametric in `wSrcAcct.isInitSplTokenV1 / wVaultAcct.isInitSplTokenV1`, `wSrcAcct.splMint / wVaultAcct.splMint`, `wSrcAcct.splOwner / wVaultAcct.splOwner`, `concreteTypedWorld.vaultKey / wAuthKey` (+4 more)
  - `A93` (alpha, 9 L): `initPortfolio_wf` Verify/Simd0460DslSafety.lean:277-285 (9 L); `finalizeProposal_wf` Verify/Simd0460DslSafety.lean:555-564 (10 L) → one decl parametric in `finalizeProposalHandler.specs / initPortfolioHandler.specs`, `finalizeProposalHandler / initPortfolioHandler`, `propWritableSpec / simpleDexSpec`, `freshPflSpec / realmReadSpec`
  - `A94` (alpha, 9 L): `insuranceWithdraw_growthReserve_invariant` Verify/Simd0460Safety.lean:348-356 (9 L); `insuranceRequest_growthReserve_invariant` Verify/Simd0460Safety.lean:358-366 (9 L) → one decl parametric in `Percolator.InsuranceModule.Pos / Percolator.InsuranceModule.WithdrawPos`, `Percolator.InsuranceModule.requestAction / Percolator.InsuranceModule.withdrawAction`, `Percolator.Verify.PromiseInsBufDelayedExitFwd.request_bounded / Percolator.Verify.PromiseInsBufDelayedExitFwd.withdraw_bounded`
  - `A95` (alpha, 9 L): `requireWritable_ro` Verify/TypedRefreshDslBridge.lean:794-802 (9 L); `requireSigner_ro` Verify/TypedRefreshDslBridge.lean:804-812 (9 L) → one decl parametric in `requireSigner / requireWritable`, `AccountView.requireSigner / AccountView.requireWritable`, `AccountView.isSigner / AccountView.isWritable`, `ABI.accIsSignerOffset / ABI.accIsWritableOffset`
  - `A106` (alpha, 8 L): `initializeAccount3_token2022_syscall_exists` Verify/TypedToken2022Guard.lean:116-123 (8 L); `transferChecked_token2022_syscall_exists` Verify/TypedToken2022Guard.lean:126-133 (8 L) → one decl parametric in `Init22Pre / Transfer22Pre`, `Init22Post / Transfer22Post`, `token2022_initializeAccount3_succeeds / token2022_transferChecked_succeeds`
  - `A118` (alpha, 7 L): `dex_unchanged_at` Verify/AbstractWorld.lean:202-208 (7 L); `mkt_unchanged_at` Verify/AbstractWorld.lean:210-216 (7 L) → one decl parametric in `d / m`, `Dex / Market`, `w.dex / w.markets`, `IsDexAcct / IsMktAcct` (+3 more)
  - `A130` (alpha, 6 L): `insurance_op3_coreRely` Verify/Promise6ProgCompanionSteps.lean:582-587 (6 L); `inc_op8_coreRely` Verify/Promise6ProgGovIncExtra.lean:781-786 (6 L) → one decl parametric in `Percolator.IncentivesModule.handleVetoPendingActivation / Percolator.InsuranceModule.handleCloseReceipt`, `inc_op8_footLam / insurance_op3_footLam`
  - `A131` (alpha, 6 L): `limitMatcher_external` Verify/Promise6ProgRg.lean:117-122 (6 L); `oracleAmm_external` Verify/Promise6ProgRg.lean:124-129 (6 L) → one decl parametric in `LimitMatcher.dispatch / OracleAmmMatcher.dispatch`, `PromiseCompanionFootprints.limitMatcher_dispatch_foot / PromiseCompanionFootprints.oracleAmm_dispatch_foot`
  - `A132` (alpha, 6 L): `certified_handler_forward` Verify/PromiseCertifiedForward.lean:114-119 (6 L); `certified_handler_forward_direct` Verify/PromiseCertifiedForward.lean:123-128 (6 L) → one decl parametric in `CheckedCursorRuntimeObligations / DirectRuntimeObligations`, `CheckedCursorMachineOutcome / CheckedExactMachineOutcome`, `checked_cursor_refines_dispatch_ok / checked_refines_dispatch_ok`
  - `A133` (alpha, 6 L): `mulDiv64Sat_foot` Verify/PromiseCoreKernelFootprints.lean:126-131 (6 L); `mulDiv64CeilSat_foot` Verify/PromiseCoreKernelFootprints.lean:132-137 (6 L) → one decl parametric in `mulDiv64CeilSat / mulDiv64Sat`
  - `A134` (alpha, 6 L): `refreshLeg_auth_spec` Verify/PromiseCoreWaveHandlersTrade.lean:756-761 (6 L); `clearDeadLeg_auth_spec` Verify/PromiseCoreWaveHandlersTrade.lean:1545-1550 (6 L) → one decl parametric in `h / run`, `handleClearDeadLeg / handleRefreshLeg`, `clearDeadLeg_both_and_auth / refreshLeg_both_and_auth`
  - `A135` (alpha, 6 L): `closeLong_rel` Verify/PromiseCoreWaveHandlersTrade.lean:1315-1320 (6 L); `closeShort_rel` Verify/PromiseCoreWaveHandlersTrade.lean:1322-1327 (6 L) → one decl parametric in `Market.oiLongOff / Market.oiShortOff`, `Market.rawBasisLongOff / Market.rawBasisShortOff`, `Market.adlLongOff / Market.adlShortOff`, `Market.set_oiLong / Market.set_oiShort` (+2 more)
  - `A145` (alpha, 5 L): `bind` Verify/LedgerTraceInitDexAccounting.lean:56-60 (5 L); `bind` SVM:Examples/Amm.lean:333-337 (5 L) → one decl parametric in `PreservesPriv.bind / RentPres.bind`, `f / k`, `PreservesPriv / RentPres`, `hf / hk` (+3 more)
  - `A146` (alpha, 5 L): `limitMatcher_exec_foreign_kept` Verify/PromiseCompanionFootprints.lean:444-448 (5 L); `oracleAmm_exec_foreign_kept` Verify/PromiseCompanionFootprints.lean:683-687 (5 L) → one decl parametric in `LimitMatcher.dispatch / OracleAmmMatcher.dispatch`, `limitMatcher_dispatch_foot.exec / oracleAmm_dispatch_foot.exec`

### DUP-49 cross-program: 13 small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)

- **Repo / labels:** aeyakovenko/percolator-lean · dup
- **Rule:** *exact* clusters: keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path), replace each other copy by a reference to it (import its file) and delete the copy; text that is identical under a different `namespace` / `open` can elaborate differently, so each swap is checked by the build. *alpha* clusters are renamed twins: the change is one decl parametric in the listed differing tokens, with the copies as its instances.
- **Spots:**
  - `E44` (exact, 8 L): keep `checkMatcher_ok_core` Core/Proofs/TradeMatcher.lean:51-58 → replace `checkMatcher_ok_step` Verify/PromiseCoreWaveHandlersTradeMatcher.lean:445-452 (8 L)
  - `E45` (exact, 8 L): keep `some_of_data_size_pos` Matchers/Proofs/Common.lean:67-74 → replace `some_of_size_pos` Oracles/Proofs/OracleAdapterCommon.lean:166-173 (8 L)
  - `E61` (exact, 6 L): keep `twm_add_k_le` Core/Proofs/TradeMatcher.lean:44-49 → replace `add_k_le` Verify/PromiseCoreWaveHandlersTradeMatcher.lean:944-949 (6 L)
  - `E63` (exact, 6 L): keep `u64_or_eq_zero_split` Incentives/Proofs/IncentivesOp5SysCpi.lean:35-40 → replace `u64_or_eq_zero_split` Insurance/Proofs/Insurance.lean:1568-1573 (6 L)
  - `E95` (exact, 3 L): keep `withdrawCompute` InsuranceModule.lean:759-761 → replace `withdrawCompute` PercolatorVault.lean:1481-1483 (3 L)
  - `E98` (exact, 3 L): keep `splV1AuthOk` Core/Audit/Withdraw.lean:36-38 → replace `rewSplV1AuthOk` Reward/Audit/RewardInitBid.lean:32-34 (3 L)
  - `E99` (exact, 3 L): keep `runCore` Vault/CrossAudit.lean:60-62 → replace `runCoreStd` Insurance/Proofs/InsuranceCpiNVCore.lean:342-344 (3 L)
  - `E100` (exact, 3 L): keep `coreOk` Vault/CrossAudit.lean:65-67 → replace `coreStdOk` Insurance/Proofs/InsuranceCpiNVCore.lean:346-348 (3 L)
  - `A60` (alpha, 11 L): `dispatch` InsuranceModule.lean:1040-1050 (11 L); `dispatch` LimitMatcher.lean:813-823 (11 L) → one decl parametric in `handleInitBook / handleInitPool`, `handleDeposit / handlePlaceOrder`, `handleFillOrders / handleWithdraw`, `handleCancelOrder / handleCloseReceipt` (+2 more)
  - `A98` (alpha, 8 L): `dispatch` EwmaOracle.lean:581-588 (8 L); `dispatch` Matcher.lean:394-401 (8 L) → one decl parametric in `handleInitEwmaOracle / handleInitPropAmm`, `handleCrank / handleUpdatePropAmm`, `handlePropAmmQuote / handleTriggerSettle`
  - `A112` (alpha, 7 L): `runCoreWithCpi_of_ok` Core/Proofs/TradeMatcherNV.lean:1234-1240 (7 L); `runInsCpi_of_ok` Insurance/Proofs/InsuranceCpiNVDep.lean:45-51 (7 L) → one decl parametric in `cpi / hCpi`, `s' / t`, `Percolator.Core.dispatch / Percolator.InsuranceModule.dispatch`, `runCoreWithCpi / runInsCpi`
  - `A116` (alpha, 7 L): `ixByte_of_bounds` Matchers/Proofs/Common.lean:115-121 (7 L); `ix_readU8` Oracles/Proofs/OracleAdapterCommon.lean:88-94 (7 L) → one decl parametric in `hFit / hOff`, `mem / readU8`
  - `A144` (alpha, 5 L): `insOk_false_of_err` Insurance/Proofs/Insurance.lean:55-59 (5 L); `exec_err_accts` Vault/Proofs/Vault.lean:61-65 (5 L) → one decl parametric in `s' / t`, `InsuranceModule.dispatch / PercolatorVault.dispatch`, `insOk / vaultOk`, `runIns / runVault` (+1 more)

