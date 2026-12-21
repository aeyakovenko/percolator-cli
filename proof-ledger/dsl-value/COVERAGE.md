# DSL value: coverage (finding → issue / draft)

Drafts and comment texts are in DRAFTS.md. PV-* are new percolator-lean drafts, LV-* new lean-svm drafts and C-* comments on existing issues. `#N` is percolator-lean unless it says lean-svm.

**Revisions:** percolator-lean 73a8384; lean-svm pin 8e28b46 and main 2db81bb.

**Already-tracked inputs checked:**
- `dsl-sweep/FILED.tsv`: lean-svm #137–#151, percolator-lean #269–#318;
- percolator-lean #319–#326;
- lean-svm #128 items 1–38 (closed);
- percolator-lean #264 (closed, superseded by #278–#318);
- REVIEW-4289bb8 / b524fb4 / leansvm-882e2da / leansvm-c3d0e1f / a759fa0 / 7cfca10.

A spot that appears only in a closed issue (#128, #264) or in a #247 comment counts as untracked, so it got a draft or comment here.

**Totals:** 13 new drafts (PV-01..03, LV-01..10) and 6 comments (C-269, C-270, C-279, C-280, C-291, C-ls141).

## Finding 1: DSL declarations larger than the hand-written code they replace

**Per-op table.**
- **Counting:** program text only (Impl + ProgImpl), non-blank comment-stripped declaration spans.
- **Hand-written column:** the code each op ran before its port (d622565 for Ops 5 / 16 / 19; 4289bb8 for Wave 4).
- **DSL column:** today's declarations at 73a8384.
- **Audit share:** the reviews measured Audit +8 (wave 1: RefinesEv / NEv / Close statements) and +2 (wave 4: Op 4 RefinesEv). The other 6 ops' Audit text is unchanged.

| Op | hand-written (rev: file:lines, LOC) | DSL now (73a8384: file:lines, LOC) | Δ | where the extra lines are → tracked in |
|---|---|---|--:|---|
| 5 InitPortfolio | d622565 SimpleOps.lean:264-272 (9) | SimpleOpsDsl.lean:71-76 + :79-89 (17), SimpleOps.lean:70-74 (5) = 22; plus the shared zero-fill kit SimpleOpsDsl.lean:13-54 (41, with Op 19) | +13 (+54 with kit) | zero-fill kit in Impl → LV-08; `freshPflSpec` / `simpleDexSpec` copies → C-291; `putPubkey` → C-269 |
| 16 ResolveMarket | d622565 SimpleOps.lean:279-298 (19), calling Kernels.lean:120-159 (40, still live for Op 17) | SimpleOpsDsl.lean:92-154 (61), :55-56 (2), SimpleOps.lean:81-85 (5) = 68 | +49 | sweep inlined as a 2nd copy → #279 + C-279; size re-checks, status RMW, key reads → C-269; branch-free → PV-01 |
| 19 CloseAccount | d622565 SimpleOps.lean:300-343 (41) + Kernels.checkAllLegsFlatLoop :461-481 (21) = 62 | SimpleOpsDsl.lean:57-70 (14), :157-195 (39), SimpleOps.lean:87-103 (15) = 68 | +6 (+27 while the dead loop stays) | 8× unrolled leg check + `condQuery` → C-269 (`allSlotsPred`); dead `checkAllLegsFlatLoop` → #270 dead-code bullet; unroll list SimpleOps:95-102 → LV-06; mandatory log event → C-ls141 / C-270 |
| 0 InitDex | 4289bb8 SimpleOps.lean:24-67 (34) + checkFreshAccount (5) + Kernels.checkSysProg (2) = 41 | InitOpsDsl.lean:18-31 (10), :90-139 (45), SimpleOps.lean:20-43 (21) = 76 | +35 | 2 stages re-read `hdr`; u8 by mask → #270 Op 0 bullet, C-269 (`argByteAt`); raw-offset zero stores → C-270; `isCanonicalTokenProg` 4th copy → C-291; `slot6` copy → C-269 |
| 2 CreateMarket | 4289bb8 SimpleOps.lean:70-146 (68) + Kernels.checkFundingCfg (4) = 72 | InitOpsDsl.lean:34-85 (47), :144-243 (90), SimpleOps.lean:46-59 (14) = 151 | +79 | `optArgU64` / `optArgPubkeyOr` with proofs in Impl (43) and 2 stages → #270 Op 2 bullet; stage-2 re-reads → C-270 item 4; `checkedAddScalar` → #291; 37 raw zero puts → C-270 item 3 |
| 4 UpdateOracle | 4289bb8 SimpleOps.lean:151-261 (94) | AdminOpsDsl.lean:19-95 (70), SimpleOps.lean:62-67 (6) = 76 | **−18** | smaller; CU spots only → PV-02 |
| 13 ClearDeadLeg | 4289bb8 TradeAndLiqOps.lean:190-235 (42) | AdminOpsDsl.lean:170-238 (57), TradeAndLiqOps.lean:191-238 (45) = 102 | +60 | 8 hand lines became a 57-line stage: second leg search + re-reads → #280 + C-280; close math copy → #282; side RMW → C-269; unroll list → LV-06 |
| 17 ClaimResolved | 4289bb8 TradeAndLiqOps.lean:239-270 (29) | AdminOpsDsl.lean:98-167 (58), TradeAndLiqOps.lean:242-257 (16) = 74 | +45 | `adminDexSpec` → #291; leg search ×2 → #280 + C-280; 3 size re-checks → C-269; distinct pairs → #291 + C-291; unroll list → LV-06 |
| **wave 1 (5/16/19)** | 90 | 199 (with the 41-line kit) | +109 | review figure: Impl +180 / ProgImpl −44 |
| **wave 4 (0/2/4/13/17)** | 278 | 479 | +201 | review figure: Impl +390 / ProgImpl −167 |

Causes named in the task, mapped:

| cause | spots | tracked in |
|---|---|---|
| duplicate size checks | 23 re-checks after minSize specs + 3 hand-spelled whole specs (Liquidate / Withdraw / Cash) | C-269 item 1 |
| re-reading args across stages | Op 2 InitOpsDsl:209-219; Op 0 :122; Op 13 AdminOpsDsl:215-220; Op 17 TradeAndLiqOps:254-255 | #270 (Op 0 / 2 bullets) + C-270 item 4; #280 + C-280 |
| explicit zero-word stores | InitOpsDsl:133, :225-239 (44 raw-offset zero puts) | C-270 item 3 |
| unrolled loops | Op 19 SimpleOpsDsl:57-64; leg search `findLegIdx2` / `3` ×8 each | C-269 item 5 (`allSlotsPred`); #280 |
| restated specs | `adminDexSpec` / `simpleDexSpec` / `dexSpec`; `freshPflSpec` / `freshAccountSpec` | #291 + C-291 |
| `adminDexSpec` vs `TradeDsl.dexSpec` | AdminOpsDsl:98-103 vs TradeDsl:27-32 | #291 (already filed) |
| `checkedAddScalar` vs `Scalar.add` | InitOpsDsl:34-37 + Verify `checkedAddScalar_ok` | #291, #296 (already filed) |
| library code living in app Impl | zero-fill kit SimpleOpsDsl:13-52; `condQuery` :65-70; `putPubkey` / `readFieldKey` :53-56; `optArg*` InitOpsDsl:40-85; `slot6` :18-19 | LV-08 (zero-fill, a lean-svm gap); C-269 (`putPubkey`, `pubkeyField`, `slot6` already at the pin); #270 (`condQuery` → #36; `optArg*` → #28) |
| unroll name lists | 16 sites, 55 lines, 119 names (26 lean-svm internals) | LV-06 |
| read / compute / write tuple plumbing (`OracleRead`, `ClaimRead`, `ClearCloseRead`, `CreateMkt*Read`, `Bucket4` …) | AdminOpsDsl:28-30, :120-121, :184; InitOpsDsl:144-147, :196-200; SimpleOpsDsl:92-94 (17 lines) | **not drafted.** This is the DSL's typed read → compute → fields interface, not a duplicate. No concrete replacement found that saves lines without losing the typed stage boundary. |

## Finding 2: runtime regressions from the DSL codegen

**ELF:**
- 115,280 B e6438d27 (Core at the a35d0e9 / 66fe2cb pins, REVIEW-a759fa0)
- → 118,432 B 8f8b9266 (a989425)
- → 122,544 B b5c0edf9 (4289bb8, +4,112)
- → 128,640 B 23910543 (b524fb4, +6,096)
- → 128,688 B d43c661b (7cfca10 = current main pin, +48 PermanentDelegate)

**CU** (devnet A/B smoke-b524fb4, b524fb4 Core vs a989425 Core, Core CU; rows quoted in the drafts):

| op | measured delta | spots → tracked in |
|---|---|---|
| 16 ResolveMarket | +202..+221 on the non-sweep arm (R16 460 / 249, D6), +94..+141 on the 8 sweep arms | branch-free compute SimpleOpsDsl:110-153 → **PV-01**; sweep copy → #279 |
| 19 CloseAccount | +41 portfolio (C1 / C2 / C4 / C17), +122 market (C3); new log line | mandatory event SimpleOpsDsl:195 → **C-ls141** (lean-svm #141: silent and tombstone are 2 half-handlers; #128 #35's `VerifiedCloseHandlerSilent` on main is not drop-in) + **C-270** item 1 |
| 4 UpdateOracle | +13..+74 (O1..O24); keeper crank +24..+40 under a 40k limit | AdminOpsDsl:66-72, :84, :85-90 → **PV-02** |
| 17 ClaimResolved | +94 on every path (Q1 / Q2 / Q4) | second leg search TradeAndLiqOps:254-255; 3 size re-checks; 3 distinct pairs → #280 + **C-280**, C-269, #291 + **C-291** |
| 13 ClearDeadLeg | +20..+31 | double search + re-reads AdminOpsDsl:215-220 → #280 + **C-280** |
| 5 InitPortfolio | +3 | none |
| 0 InitDex | **−155 / −156** (improved) | explicit genesis stores; keep (C-270 item 3 keeps them unrolled) |
| 2 CreateMarket | **−324..−342** (improved) | same |

- **Redundant distinct-pair checks:** Op 17 AdminOpsDsl:140 (#291), Op 16 SimpleOpsDsl:98 and Op 19 :162 (**C-291**). Dropping them from NEv handlers needs `safeDistinct` for NEv (**LV-03**).
- **Redundant size checks:** **C-269** item 1.
- **New program ids:** PV-01, PV-02, C-269 items 1–5, C-270 item 3 and C-291 change Core program text. Each draft or comment carries the upgrade-rule line: new ELF, new program ids, land with the next planned Core redeploy. LV-06 (unroll lists) is expected to be byte-identical; check with strict certify + `cmp`.

## Finding 3: lean-svm DSL internal slop (each a lean-svm `dup` draft)

| item | spots (main 2db81bb) | at pin 8e28b46? | draft |
|---|---|---|---|
| Three duplicate event hierarchies (review: about −850) | DslEvent.lean:92-372 (237 LOC); DslMultiWrite.lean:611-887 (242); DslBranch.lean:584-911 (296). They differ from the base structures only in `event : … → DeclEvent` vs `… → Event` | yes | **LV-02**, **LV-03**, **LV-04** (one per file pair, about −770 LOC total) |
| `BranchHandlerN` vs `VerifiedHandlerN` (review: about −300) | DslBranch.lean:123-564 vs DslMultiWrite.lean:277-571 | yes | **LV-05** |
| Duplicated SPL / Token-2022 commit proofs (review: about −800) | Only statement-matched pairs are claimed: `mirrorExecTransferChecked_tok22_core` DslCpiEffect:934-1061 ≅ `Token2022Transfer.mirrorExecTransferChecked_prep` :116-195; `spl_after_post_slots` ≅ `VerifiedCpiHandler2.spl_after_post`; `memStackOr_writeWords_dirty_gen` ≅ `…_dirty`; `backward_spl_ok_slots` ≅ `backward_spl2022_ok_slots` + 5 wrappers | yes | **LV-09**. The −800 estimate is not claimed. The review's Percolator half (moving AbstractToken2022VaultCpi onto §6, about −600..−900) is **not drafted**: Percolator's `mirrorExecTransferChecked_ext_frame` (AbstractToken2022VaultCpi.lean:294) already builds on lean-svm `mirrorExecTransferChecked_prep`, and no statement pair to lean-svm §6 was matched. Only the `ForeignLamLe` part is tracked (lean-svm #150 comment). |
| **New:** `DslSplSelfAuth*` ≅ `DslSplForward*` | 6 files, 3,394 raw lines; 17 cluster pairs, about 1,600 duplicated lines | **no** (main only, #34) | **LV-01** |
| Hand-kept unroll name lists | 7 lean-svm tables + 16 Percolator call sites; the automatic `collectDslDecls` exists but `unroll_entry` is its only user | yes (tables) | **LV-06** |
| `Svm.Decl` imports every extension (+26 Percolator allowlist rows) | Svm/Decl.lean:6-32 (unchanged on main); DeclExt gates only 3 modules; 21 of the 26 rows unused by Percolator | yes | **LV-07** (+ C-269 item 6 for the Percolator side) |
| **New:** `zeroFillWrites` is unrolled | DslCloseSilent.lean:301-303 vs Percolator's loop-backed `Impl.zeroWrites` | no (main only, #36) | **LV-08** |
| **New:** silent close and tombstone close are two half-handlers | DslLifecycle.lean:556-581 vs DslCloseSilent.lean:34-43 (+ F49 `backward_ok` twin) | silent: main only | **C-ls141** |
| Other dup clusters from the scan | DslPubkeyQuery readers (F11 / F29 / F39), DslIxOpt widths (F23 / F50 / F52), DslSpecN arities (F21), `safeDistinct` (F24), `memReadBytes_4_writeU32_same` exact (F31, main only), vault delta (F17), bound target (F35), sysvar bounded (F37), plan prefixes (F19) | yes, except F31 | **LV-10** |
| Scan hits not drafted | F55 (`ChainStep` ×3 in ChainExt / DslLiveness / World), F45 (Create / Realloc `backward_ok`), F47 / F53 / F54 / F56 (≤ 13 dup lines, same-file variants) | | not statement-checked or below threshold |

## Finding 4: transition slop

| item | spots | tracked in |
|---|---|---|
| Old Verify spec chains re-proved over DSL handlers: SDK-level run lemmas and Op 17 NEv peel (b524fb4) | `freshSpec` / `dexSpec` / `progSpec_check_ok`, `findLegIdx*_run_iff`, `writeU64_mem_byte` ×2, `optArg*_run_ok`, `getClockSlot_ok`, `claimPayout_*` peel | #296 (filed), lean-svm #149 |
| Ops 5 / 16 / 19 post-states re-derived next to the RefinesEv / NEv / Close iffs (4289bb8, +2,033) — **not in #296** | `initPortfolio_effect`, `resolveMarket_effect`, `closeAccount_effect`, `op16` / `op19_*_constructive`, 2 exact copies of Core/Proofs `*_bounded`, 5 byte-patch lemmas | **PV-03** |
| Sweep-equivalence proofs (3-stage kernel vs Scalar compute) | AbstractSimpleSpecs:1104-1415, WaveHandlersSimple:568-819 | **C-279** |
| Ops 0 / 2 / 13 stage-run specs (b524fb4, review item (iv) ≈ 1,190) — **not in #296's body** | `initDexCheck_spec`, `dex_writeWords_spec`, `initDexWrite_spec`, `createMarketValidate_spec`, `mkt_writeWords_spec`, `createMarketInit_spec`, `clearDeadLegClose_ctx`, `clearDeadLegClose_fwd`, `op13_close_and_sync`, … They feed Core/Proofs Audit proofs, so they are not dead today; they go once those ops are single declared handlers | **C-270** item 5 |
| Op 13 / 17 second-search lemmas | `findLegLoop_congr`, `findLegLoop_go`, `settle_keeps_leg_meta` | **C-280**, #298 |
| `handleClearDeadLeg_eq` exact twin | Core/Proofs/WindDown.lean:1363-1400 = Verify/PromiseCoreCranksFwd.lean:386-423 | #298 (filed) |
| Dead old handlers | Ops 10 / 11 / 23 old text TradeAndLiqOps.lean:77-179, :265-538 | #278 (filed) |
| Dead kernels after the ports | `checkAllLegsFlatLoop` Kernels:461-481, `checkFundingCfg` :84-87, `checkSysProg` :62-63 (still in the tree at 73a8384, Verify-only users) | #270 dead-code bullet (filed) |
| Verify growth 60.8K → 83.8K (#264 figures) | `#264` was closed as line-count-only and superseded by #278–#318 | the uncovered remainder is PV-03 + C-279 + C-270 item 5 + C-280. Verify is 75,215 LOC at 73a8384 by this counter (a different counter from the reviews') |

## Finding 5: acceptance rule (#247 follow-up)

Dropped as a process issue, per the owner's clarification. It cannot be stated without per-op spots, and every spot is already a draft or comment above.

The per-op before / after table is under Finding 1; each row names its files and lines and points to the drafts that remove its excess. When filing, the #247 port reviews can link that table. Ops that already meet "no more lines than the hand-written code":
- Op 4 (−18);
- Op 19 once `checkAllLegsFlatLoop` is deleted (+6, about 0 after C-269 item 5);
- Ops 0 / 2 already beat the hand-written code on CU, though not on lines.
