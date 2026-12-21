# DSL value: issue drafts (does the lean-svm DSL save audited lines?)

**Scope.** These drafts cover the measured cost of the Core DSL ports: Ops 5 / 16 / 19 (e2f19ca..4289bb8) and Wave 4, Ops 0 / 2 / 4 / 13 / 17 (1088277..b524fb4). They also cover lean-svm's own DSL duplication and the Verify transition slop.

**Revisions.** Static review only: git show / archive / grep on the read-only clones, nothing built.
- percolator-lean: `origin/main` 73a8384. Every Percolator `file:line` is at 73a8384, under `Percolator/`, unless a revision is named.
- lean-svm: Percolator's pin 8e28b46 (lake-manifest.json) and `origin/main` 2db81bb. Every lean-svm `file:line` is at main 2db81bb, under `LeanSVM/`. Each cluster says whether it also exists at the pin.

**Method.**
- LOC is non-blank, comment-stripped declaration spans: `dsl-sweep/tools/decls.py` over `audit-surface/audit_surface.py`.
- Duplicates come from `dsl-sweep/tools/dupscan.py`. It was run on lean-svm `LeanSVM/Verify` (non-Test) at main and at the pin, with the "must contain a Percolator decl" filter turned off. Cluster ids (F*, E*, A*) refer to that main run.
- CU figures are quoted inline from the devnet A/B run `lean-devnet/smoke-b524fb4/cu-table.txt`, 2026-12-21:
  - new = b524fb4 Core, 128,640 B;
  - control = a989425 Core, 8f8b9266, 118,432 B.
  - Core program text of the 8 ported ops is unchanged b524fb4..73a8384. Only a comment changed (REVIEW-7cfca10 §1).

**Owner rules applied.**
- Each draft names the exact declarations / lines, what makes them redundant, and the replacement.
- There are no line-count-only drafts, no umbrella drafts and no process drafts. Finding 5, the acceptance rule, is not a draft. Its per-op spots are folded into the drafts and comments below, and its table is in COVERAGE.md.
- Where an open issue already tracks a spot, the draft is a comment on that issue.

**ELF rule** (from the upgrade-rule memory): a draft that changes program text changes the ELF, so it needs new program ids at the next redeploy. Land it with the next planned Core redeploy, not alone.

**Counts.**
- New drafts: 13. That is 3 in percolator-lean (PV-01..03) and 10 in lean-svm (LV-01..10).
- Comments on existing issues: 6. Five go on percolator-lean #269 / #270 / #279 / #280 / #291 and one on lean-svm #141.

---

## New drafts: aeyakovenko/percolator-lean

### PV-01: Op 16 ResolveMarket computes the full dust / orphan sweep on every call (+94..+221 CU)
- **Labels:** `enhancement` (ELF change: new program ids)
- **Body:**
  - **Measured** (devnet A/B, new b524fb4 vs control a989425, Core CU of Op 16; Op 16 text identical at 73a8384):
    - `totPnl ≠ 0` (no sweep), so the hand-written code skipped the sweep:
      - R16.resolve 460 vs 249 (**+211**);
      - D6.resolve-W / -B / -Z +211 / +202 / +202;
      - C3.pre-resolve +163;
      - journey / withdraw suites +221, trade +210, deposits +160, payouts +128.
    - `totPnl = 0` (sweep), all 8 {ins, rew, buf} authority combinations S.IWB … S.iwb: +94..+141.
  - **Spots:** `Impl.resolveMarketHandler` Core/Impl/SimpleOpsDsl.lean:97-154 (58 LOC). The hand-written code it replaced is d622565 Core/SimpleOps.lean:279-298 (19 LOC), which ends with `Kernels.sweepResolvedDust` (Core/Kernels.lean:120-159). That kernel returns immediately when `totPnl ≠ 0`.
    - :110-117 read the 4 Dex bucket words plus 3 stored 32-byte keys (12 word loads + 3 `pubkeyEq4`) on every call. Only the sweep arm uses them.
    - :123 `let sweep := totPnl == 0`. Then :125-145 run 14 `Scalar.add` / `Scalar.sub` on every call; with `sweep = false` every operand is 0.
    - :147-149 (`f₁`) rewrite the 4 Dex words with unchanged values. :151-152 (`f₂`) rewrite `rewardAccrued` / `buffer` / `insurance` / `realizedPool` unchanged.
  - **What is redundant:** on the `totPnl ≠ 0` arm, 12 loads, 14 checked ops and 8 stores that cannot change any byte.
  - **Change:** declare Op 16 as a 2-arm `BranchHandlerNEv` (lean-svm DslBranch, at the pin) on `totPnl == 0`. This was the original DSL-FIXABLE-GAPS C5 plan; REVIEW-4289bb8 §5 asked for it again.
    - **false arm:** writes `status` (byte RMW, or `putU8` per the #269 comment), `resolvedNum`, `resolvedDen` and `insFronted := 0` on the market. It reads no Dex word and no keys.
    - **true arm:** today's sweep body. Make it the single sweep home of #279, shared with Op 17.
    - `resolveMarket_refines_dispatch` (Core/Proofs/SimpleOpsDsl.lean:190) becomes a refinement of the branch model. Audit RefinesNEv → the branch form; the #200 rule applies.
  - **Expected:** the common arm returns to about the control CU. Measure the ELF delta, because the arms duplicate the prefix.
  - **Related:** #279 (sweep in 4 copies); this draft is its runtime half.

### PV-02: Op 4 UpdateOracle — `netDelta` tested 3×, u8 arg read as a masked u64 (+13..+74 CU)
- **Labels:** `enhancement` (ELF change: new program ids)
- **Body:**
  - **Measured** (Core Op 4 CU, new vs control):
    - O1 empty snap **+13**, O24 price max +23;
    - O3 / O5 clamp +33 / +26;
    - O7 funding cap +65, O12 opposing flip +63, O15 down-opposing **+74**;
    - O18 premium decay +42.
    - Keeper path (adapter Crank → CPI Op 4): K1..K4 +24..+40 on a 2.6k..3.4k CU crank tx under the keeper's 40k limit, so there is no keeper impact.
    - Op 4's Impl is **smaller** than the hand-written code: 94 → 76 LOC (4289bb8 Core/SimpleOps.lean:151-261 vs Core/Impl/AdminOpsDsl.lean:19-95 + Core/SimpleOps.lean:62-67). Op 4 is therefore a CU spot, not a verbosity spot.
  - **Spots** (CU attribution per spot is inferred, not measured):
    - Core/Impl/AdminOpsDsl.lean:66-72 test the same predicate repeatedly:
      - `condScalar (netDelta > 0)` (:66) and `condScalar (netDelta == 0)` twice (:67, :69);
      - `condScalar netLong` twice (:71, :72);
      - the hand-written baseline skipped the whole side pay when `netDelta = 0` (4289bb8 Core/SimpleOps.lean:254-255).
    - Core/Impl/AdminOpsDsl.lean:84 `((← Query.arg 9) &&& 0xFF).toUInt8`: a u64 load plus a mask for the 1-byte `fundSign`.
    - Core/Impl/AdminOpsDsl.lean:85-90 read `maxMoveBps`, `fundingCfg`, `kLong`, `kShort` and `premiumEwma` on every call, including the empty-market snap and the rejects. The hand code read `maxMoveBps` / `fundingCfg` only on the non-empty arm (4289bb8 SimpleOps.lean:214, :220).
  - **Change:**
    - Replace :66-72 with one `condScalar (netDelta == 0) (Scalar.pure (kL, kS)) (do let dK ← checkedMul …; let g ← …; let l ← …; …)` that returns both new k values from the false arm.
    - Read `fundSign` with `Query.argByteAt 9` (lean-svm Query.lean:343, #28, at the pin).
    - Keep the eager reads of :85-90. The read stage cannot be lazy without a `condQuery` per field, which costs more lines than the few CU it saves.
    - The extra exact-size check at :81 is listed in the #269 comment.

### PV-03: Verify re-proves the Op 5 / 16 / 19 post-states by unfolding the DSL bytes, next to the Refines iffs that already state them
- **Labels:** `dup`
- **Body:** 4289bb8 added +2,033 stripped lines in 3 Verify files (+1,295 / +276 / +462). Declaration diff d622565 → 4289bb8; spans below are at 73a8384.
  - **Copies of theorems that already exist in Core/Proofs/SimpleOpsDsl.lean:**
    - `resolveMarket_bounded` Verify/AbstractSimpleSpecs.lean:1143-1178 (36) restates `Core.Proofs` `resolveMarket_bounded` Core/Proofs/SimpleOpsDsl.lean:132-160: same statement `resolveMarketHandler.toUpdateNEv.Bounded`, same proof skeleton.
    - `closeAccount_bounded_aux` Verify/AbstractSimpleSpecs.lean:2523-2596 (74) restates `closeAccount_bounded` Core/Proofs/SimpleOpsDsl.lean:215-265.
    - **Change:** delete both and use the Core/Proofs ones.
  - **Effect lemmas re-derived from the unrolled handler, which the ∀ iff already gives:**
    - `initPortfolio_effect` AbstractSimpleSpecs.lean:544-789 (246; +184 in 4289bb8);
    - `resolveMarket_effect` :1690-1976 (286; +215), with helpers `resolveMarket_compute_spec` :1523-1629 (107) and `resolveMarket_mktRead_helper` :1640-1687 (48);
    - `closeAccount_effect` :2599-2745 (147; +99), with `closeTail` :2446-2521 (76; +40);
    - `op16_resolveMarket_constructive` PromiseCoreWindDownFwd.lean:458-758 (301; +233);
    - `op19_closeAccount_constructive` PromiseCoreWindDownFwd.lean:54-308 (255; +166).
    - The same post-states are concluded by:
      - `initPortfolio_refines_dispatch` (Core/Proofs/SimpleOpsDsl.lean:106, Audit `RefinesEv`);
      - `resolveMarket_refines_dispatch` (:190, `RefinesNEv`);
      - `closeAccount_refines_dispatch` (:348, `RefinesClose`).
      - Each gives `success ↔ Enabled` and `post = commit (model words)`.
    - **Consumers to repoint:**
      - Core/Proofs/WindDown.lean:308 (`resolveMarket_effect`);
      - Core/Proofs/AdminAndOracle.lean:610 (`initPortfolio_effect`) and :1468 / :1511 / :1538 (`closeAccount_effect`);
      - Core/Proofs/LedgerC14.lean:85 and Core/Proofs/LedgerNV.lean:548 (`initPortfolio_effect`);
      - Verify/PromiseCoreWaveHandlersSimple.lean:262.
  - **Byte-patch lemmas that exist only because Op 16 writes its status byte by a word-0 read-modify-write (SimpleOpsDsl.lean:107, :120-121):**
    - `writeU64_patch_byte4` AbstractSimpleSpecs.lean:1446-1521 (76), `u32_write_self` :1417-1444 (28), `writeU64_magic_zero_eq_u32` :462-505 (44);
    - `writeU32_readU32_self` PromiseCoreWindDownFwd.lean:394-421 (28), `writeU64_readU64_self` :423-442 (20).
    - **Change:** use `putU8` (lean-svm DslSubWordAndSize.lean:305, #21, at the pin). Its readback / frame lemmas replace these 5 (see the #269 comment).
  - **Change:**
    - (1) Delete the 2 copies now.
    - (2) Re-prove each consumer of the `*_effect` lemmas from the `*_refines_dispatch` theorem plus `eval` of the declared model, and delete the effect lemmas and the 2 `_constructive` re-derivations.
      - **Limit for Op 19:** `RefinesClose` is stated under `LocalTxSetup` (Nodup metas). So the dest = authority close (`dup_of 1`) stays on `closeAccount_effect` until lean-svm #141 (a close dest that aliases the owner) lands.
      - Ops 5 / 16 have a strict unpack, so the iff covers every accepted transaction.
    - (3) Delete the byte-patch lemmas after the `putU8` adoption.
    - **#200 rule:** keep every ledger-pinned statement (`handle*_spec`, `op16` / `op19_*_constructive`) and change only its proof.
  - **Not here:** the sweep-equivalence proofs (`resolveDustSweep_stage1..3`, `_eq_3stage`, `_scalar_eq`, `_pres`, `_trace`) are in the #279 comment.

---

## New drafts: aeyakovenko/lean-svm (label `dup`, create it on filing)

### LV-01: `DslSplSelfAuth*` (6 files, main only) is a renamed copy of `DslSplForward*`
- **Labels:** `dup`
- **Body:**
  - **Where it came from:** #128 item 34 (73db0c3) added the self-authority (`auth = src`) TransferChecked forward / iff as 6 new files, 3,394 raw lines:
    - DslSplSelfAuth.lean (521), DslSplSelfAuth2022.lean (473), DslSplSelfAuthCall.lean (766), DslSplSelfAuthCore.lean (605), DslSplSelfAuthV1.lean (549), DslSplSelfAuthV1Iff.lean (480).
    - None of it is at Percolator's pin 8e28b46, so changing it breaks no downstream user.
  - **Copies** (dupscan fuzzy clusters on main; dup lines = lines identical to the largest copy). The sum is about 1,600 duplicated lines:
    - F0 (315): `token2022_ata170_callee_admits` DslSplForward2022.lean:196-570 ≅ `token2022_ata170_selfAuth_callee_admits` DslSplSelfAuth2022.lean:100-470.
    - F1 (257): `splCall_run_fwd_v1` / `_2022` DslSplForwardCall.lean:258-401 / :429-613 ≅ `splCall_run_fwd_v1_selfAuth` / `_2022_selfAuth` DslSplSelfAuthCall.lean:415-530 / :534-692.
    - F2 (235): `verifiedCpiEffect_spl2022_iff` DslSplForward.lean:510-739 ≅ `verifiedCpiEffect_splDyn_selfAuth_iff` DslSplSelfAuth.lean:24-260 and `verifiedCpiHandler2_spl_selfAuth_iff` DslSplSelfAuthV1Iff.lean:249-427.
    - F3 (183): `tokenTransferCheckedSigned_fwd_core` DslSplForwardSigned.lean:199-416 ≅ `…_selfAuth_fwd_core` DslSplSelfAuthV1.lean:109-319.
    - F4 (127): `mirrorExecTransferChecked_fwd` DslSplForwardCore.lean:536-744 ≅ `…_selfAuth_fwd` DslSplSelfAuthCore.lean:347-602. The statements differ only in `TransferViewsGeom` vs `TransferViewsGeomSelfAuth` and `hA3 : … = auth` vs `= src`.
    - F6 (103): `splV1_callee_admits` DslSplForwardV1.lean:354-485 ≅ DslSplSelfAuthV1.lean:409-546.
    - F7 (90): `TxSlotBundle.transferViewsGeom_of_mid` DslSplForwardBridge.lean:233-350 ≅ `transferViewsGeomSelfAuth_of_mid` DslSplSelfAuthCall.lean:104-216.
    - F13 (59): `midState_memStackOr_distinct` DslSplForward.lean:43-102 ≅ `midState_memStackOr_gen` DslSplSelfAuthV1Iff.lean:40-99.
    - F16 (49): `accountTlvValid_of_layout` / `boolExtEnabled_false_of_layout` DslSplForward2022.lean:95-141 ≅ `…_sa` DslSplSelfAuth2022.lean:50-96.
    - F18 (41): `tokenTransferChecked_fwd_core` DslSplForwardSigned.lean:46-104 ≅ DslSplSelfAuthV1.lean:49-105.
    - F26 (27): `SplChainPreV1` / `SplChainPre2022` DslSplForwardCall.lean:24-50 / :82-114 ≅ `…SelfAuth` DslSplSelfAuthCall.lean:22-48 / :52-85.
    - F28 (26): `token2022DataApart_of_mid` DslSplForwardBridge.lean:353-482 ≅ DslSplSelfAuthCall.lean:218-338.
    - F33 (20): `store4_accs_ok` DslSplForwardSigned.lean:15-42 ≅ `store4_accs_selfAuth` DslSplSelfAuthV1.lean:19-46.
    - F34 (19): `TransferViewsGeom` DslSplForwardCore.lean:43-69 ≅ `TransferViewsGeomSelfAuth` DslSplSelfAuthCore.lean:21-46.
    - F38 (16): `midAcct_clean` DslSplForward.lean:25-41 ≅ `midAcct_clean_gen` DslSplSelfAuthV1Iff.lean:22-38.
    - F41 (14): `SplV1TransferPre` / `Token2022Ata170TransferPre` ≅ `SplV1SelfAuthPre` / `Token2022Ata170SelfAuthPre`.
    - F43 (14): `splCall_run2022_back_req` DslSplForwardBack2022.lean:436-456 ≅ `…_dyn` DslSplSelfAuthV1Iff.lean:218-243.
  - **Single home:** DslSplForward*, with the authority as a parameter, `auth : AuthRole := .separate (i : ι) | .self`.
    - `TransferViewsGeom` keeps `nodup` over [src, mint, dst] plus `auth` only when `.separate`.
    - The 4th account-info pointer equals `src` when `.self`.
  - **Change:**
    - Restate each DslSplForward* theorem over `AuthRole` and make every `*_selfAuth*` name an `abbrev` / one-line instance with `.self`.
    - Delete the 6 SelfAuth files' bodies (about −1,600 lines).
    - Do it before Percolator adopts #34 (percolator-lean #269), so that no downstream proof names the copies.

### LV-02: `UpdateEv` / `VerifiedHandlerEv` (DslEvent) duplicate `Query.Update` / `VerifiedHandler` except for the event type
- **Labels:** `dup`
- **Body** (present at the pin 8e28b46):
  - **The structures:**
    - `UpdateEv` DslEvent.lean:92-247 (133 LOC) and `VerifiedHandlerEv` DslEvent.lean:254-372 (104);
    - against `Query.Update` QueryUpdate.lean:17-266 (173) and `VerifiedHandler` VerifiedHandler.lean:614-762.
    - The only field difference is `event : α → UInt64 → β → DeclEvent` (DslEvent.lean:97, :262) vs `… → Event` (VerifiedHandler.lean:622).
  - **Theorem twins** (dupscan, main):
    - F5 `UpdateEv.performs` DslEvent.lean:152-171 ≅ `Update.performs` QueryUpdate.lean:68-89;
    - F30 `UpdateEv.verifySlots` DslEvent.lean:199-247 ≅ `Update.verifySlots` QueryUpdate.lean:122-162;
    - F9 `VerifiedHandlerEv.backward_ok` DslEvent.lean:315-338 ≅ `VerifiedHandler.backward_ok` VerifiedHandler.lean:680-701;
    - F27 `backward_ok_prefix` DslEvent.lean:340-354 ≅ VerifiedHandler.lean:881-895;
    - F15 `verify_prefix` DslEvent.lean:356-372 ≅ VerifiedHandler.lean:747-762.
  - **Change:**
    - Make `Update.event` / `VerifiedHandler.event` a `DeclEvent` (`Option Event`); an always-logging handler passes `some e`.
    - Define `UpdateEv := Update` and `VerifiedHandlerEv := VerifiedHandler` as `abbrev`s, so the names keep resolving for Percolator (Ops 0 / 2 / 4 / 5 / 14 / 21 / 22 declare `VerifiedHandlerEv`).
    - Prove `performs` / `verifySlots` / `backward_ok` / `backward_ok_prefix` / `verify_prefix` once, and delete the DslEvent.lean copies (about −230 LOC).
  - **Downstream:** Percolator's unroll lists name `VerifiedHandlerEv.run` / `toUpdateEv` only through `unroll_handler` (DslEvent.lean:442 table), so the `abbrev`s keep them working. Coordinate with percolator-lean #269.

### LV-03: `UpdateNEv` / `VerifiedHandlerNEv` (DslMultiWrite) duplicate `UpdateN` / `VerifiedHandlerN` except for the event type
- **Labels:** `dup`
- **Body** (present at the pin):
  - **The structures:** `UpdateNEv` DslMultiWrite.lean:611-751 (124) and `VerifiedHandlerNEv` :756-887 (118), against `UpdateN` :277-427 (146) and `VerifiedHandlerN` :430-571 (125). The field difference is `event : … → DeclEvent` (:616, :764) vs `… → Event` (:282, :438).
  - **Twins:**
    - F5 `performs` :328-349 ≅ :669-689;
    - F8 `verifySlots` :371-414 ≅ :704-751 (44 / 48 LOC);
    - F20 `safe` :453-468 ≅ :784-798;
    - F9 `backward_ok` :476-497 ≅ :810-833;
    - F15 `verify_prefix` :533-547 ≅ :850-865.
  - **Consequence downstream:**
    - `DslSpecN.VerifiedHandlerN.safeDistinct` (DslSpecN.lean:324, #24 / #29) exists for `VerifiedHandlerN` only. Percolator's Ops 13 / 16 / 17 are `VerifiedHandlerNEv`, so they keep runtime `distinct` checks that their strict unpack already makes:
      - Core/Impl/AdminOpsDsl.lean:140 `[(0, 1), (0, 2), (1, 2)]`;
      - Core/Impl/SimpleOpsDsl.lean:98 `[(0, 1)]`.
  - **Change:**
    - `UpdateN.event : … → DeclEvent`;
    - `UpdateNEv := UpdateN` and `VerifiedHandlerNEv := VerifiedHandlerN` as `abbrev`s, with `mk2..mk4` kept;
    - prove the 5 theorems once, which gives `safeDistinct` to the NEv handlers for free;
    - delete :611-887 (about −240 LOC).

### LV-04: `BranchUpdateNEv` / `BranchHandlerNEv` (DslBranch) duplicate `BranchUpdateN` / `BranchHandlerN` except for the event type
- **Labels:** `dup`
- **Body** (present at the pin):
  - **The structures:** `BranchUpdateNEv` DslBranch.lean:584-761 (162) and `BranchHandlerNEv` :766-911 (134), against `BranchUpdateN` :123-335 (191) and `BranchHandlerN` :341-564 (192). The field difference is `eventTrue` / `eventFalse : … → DeclEvent` (:592-593, :777-778) vs `… → Event` (:131-132, :352-353).
  - **Twins:**
    - F5 `performs` :219-251 ≅ :678-706;
    - F8 `verifySlots` :277-320 ≅ :714-761;
    - F20 `safe` :373-398 ≅ :799-821;
    - F9 `backward_ok` :433-459 ≅ :841-869;
    - F27 `backward_ok_prefix` :468-483 ≅ :871-886;
    - F15 `verify_prefix` :502-516 ≅ :888-902.
  - **Change:**
    - Use `DeclEvent` in `BranchUpdateN` / `BranchHandlerN`;
    - make the Ev names `abbrev`s;
    - delete :584-911 (about −296 LOC).
  - **Downstream:** Percolator declares no `BranchHandlerN*` (it only reaches the names through the `unroll_branch` macro table), so nothing breaks there. Land it with or before LV-05.

### LV-05: `BranchHandlerN` re-proves the `VerifiedHandlerN` chain; it is `VerifiedHandlerN` over `β₁ ⊕ β₂`
- **Labels:** `dup`
- **Body** (present at the pin):
  - **Duplication:** `BranchUpdateN` DslBranch.lean:123-335 (191) + `BranchHandlerN` :341-564 (192) re-prove, per branch structure, the chain that `UpdateN` / `VerifiedHandlerN` (DslMultiWrite.lean:277-571, 271) already prove. The fuzzy clusters line up the same theorems:
    - F5 `performs` DslBranch.lean:219-251 ≅ DslMultiWrite.lean:328-349;
    - F8 `verifySlots` :277-320 ≅ :371-414;
    - F20 `safe` :373-398 ≅ :453-468;
    - F9 `backward_ok` :433-459 ≅ :476-497;
    - F15 `verify_prefix` :502-516 ≅ :533-547.
  - **Change:**
    - Define `BranchHandlerN k ι len α β₁ β₂ := VerifiedHandlerN k ι len α (β₁ ⊕ β₂)`, with `compute := condScalar c (inl <$> c₁) (inr <$> c₂)`, `fields := Sum.elim` and `event := Sum.elim eventTrue eventFalse`.
    - Keep only the branch-specific corollaries `PostSpec.on_true` / `on_false` and the `condWrites` / `whenWrites` / `appendWrites` / `condScalar` kit (DslBranch.lean:21-120).
    - Delete :123-564 except those corollaries (about −300 LOC).
    - Percolator PV-01 (Op 16 split) then uses the same handler type as every other N-target op.

### LV-06: Every `unroll_*` front end has its own hand-kept unfold table, and downstream call sites list lean-svm internals; `collectDslDecls` already does this automatically
- **Labels:** `dup`
- **Body:**
  - **Hand tables in lean-svm (main):**
    - `unrollBaseDecls` DslEvent.lean:442-463 (`unroll_handler`, :518-528);
    - the `unroll_branch` macro table DslBranch.lean:917-933;
    - `unroll_multi` DslMultiWrite.lean:893-907;
    - `unroll_post_stage` DslPostStage.lean:570;
    - `unroll_trail_matcher` DslTrailAndMatcher.lean:690;
    - `unrollLoopDecls` DslLoop.lean:662-681;
    - `entryExtraDecls` / `entryBaseDecls` DslGenericEntry.lean:150 / :188.
    - The tables are not closed under each other. `unroll_branch` lacks the DslMultiWrite NEv names and the DslLoop names, so a caller that mixes them must list them by hand.
  - **The automatic collector already exists:** `collectDslDecls` DslGenericEntry.lean:217-240 walks the term and collects every non-recursive DSL-carrier definition. It is used only by `unroll_entry` / `unroll_entry_flat` (:333-354).
  - **Downstream cost: percolator-lean 73a8384 program text.** There are 16 call sites, 55 lines and 119 hand-listed names, 26 of them lean-svm internals:
    - Core/TradeAndLiqOps.lean:227-234: Op 13 lists `DslLoop.findMapList`, `DslLoop.queryFail`, `Query.branch`, `VerifiedHandlerNEv.run`, `.toUpdateNEv`, `UpdateNEv.run` and `wordStoresN` under `unroll_branch`.
    - Core/TradeAndLiqOps.lean:244-252: Op 17, the same 7 names.
    - Core/SimpleOps.lean:95-102: Op 19 lists `CloseWithTombstone.run`, `.toCloseHandler`, `VerifiedCloseHandler.run`, `.toClose`, `Query.Close.run`, `.tail`, `writesSnoc` and `condWrites`.
    - Core/SimpleOps.lean:22-24, :41-42, :48-51, :53-54, :64-66, :72-73, :83-84, :109, :113; Core/Impl/TradeDsl.lean:156-160, :234-236; Core/Impl/LiquidateDsl.lean:69, :74.
  - **Change:**
    - `unroll_handler` calls `collectDslDecls` on its term and unions one base table: merge `unrollBaseDecls`, `entryBaseDecls`, `unrollLoopDecls` and the 4 macro tables, or tag the DSL internals with an `@[dsl_unfold]` attribute.
    - `unroll_branch` / `unroll_multi` / `unroll_post_stage` / `unroll_trail_matcher` / `unroll_loop` become aliases.
    - The list argument stays optional, for user helpers that are recursive.
    - Downstream, the 16 Percolator sites drop their lists (55 → 16 lines of audited program text).
  - **Verify:** the emitted body is the same `Eq.refl` term if the unfold set is a superset. Check that Percolator's 12 ELFs are byte-identical with strict certify + `cmp` before and after.

### LV-07: `Svm.Decl` imports every DSL extension; downstream Audit allowlists grow for modules they never use
- **Labels:** `dup`
- **Body:**
  - **Spots:**
    - Svm/Decl.lean:6-32 imports 27 Dsl / Simd modules. The import list is unchanged pin → main: the same 32 imports.
    - `Svm/DeclExt.lean` (main, 73db0c3) gates only the 3 newest: `DslSplSelfAuth`, `DslCpiPostCheck`, `DslCloseSilent`.
    - Percolator: AuditChecker.lean:62-140 `auditedSdkReachMods` had to add 26 modules in 7cfca10 (`git diff b524fb4 7cfca10 -- Percolator/AuditChecker.lean`). At 73a8384, **21 of those 26 have no use** in Percolator program, Impl or Audit text (identifier match against the modules' declarations at the pin):
      - DslCpiBind, DslCpiEffectExt, DslCpiTraceErr, DslFeeds, DslFeedsChainlink, DslIxOpt, DslIxSysvar, DslLedgerExt, DslLiveness;
      - DslPdaAndDelta, DslPlanRefine, DslPubkeyQuery, DslSpecN;
      - DslSplForward, DslSplForwardCore, DslSplForwardBridge, DslSplForwardCall;
      - DslSubWordAndSize, DslTrailAndMatcherExt, Simd0460, Simd0460Bridge.
  - **Change:**
    - Keep in `Svm.Decl` only what declaring a handler needs: Query, VerifiedHandler, VerifiedCpiHandler, DslArith, DslEvent, DslLoop, DslMultiWrite, DslBranch, DslLifecycle, DslGenericEntry, DslLedger, DslCpiEffect. Add DslSubWordAndSize / DslPubkeyQuery / DslIxOpt / DslSpecN if you want them on by default, since Percolator is asked to adopt them (#269).
    - Move Feeds, FeedsChainlink, IxSysvar, Liveness, LedgerExt, CpiTraceErr, CpiBind, PlanRefine, Simd0460Bridge, SplForward*, TrailAndMatcherExt and CpiEffectExt to `Svm.DeclExt`, or to per-feature `Svm.Decl.*` modules that a program imports explicitly.
    - Downstream, Percolator removes the allowlist rows for the modules it does not import.

### LV-08: `zeroFillWrites` (#36) unrolls one store per word; adopting it grows the downstream ELF. Ship the loop-backed form
- **Labels:** `dup`
- **Body:**
  - **Spots:**
    - DslCloseSilent.lean:301-303 (main only) defines `zeroFillWrites startOff n next` as `n` nested `Writes.put … 0`, so it emits `n` stores.
    - Percolator already has a loop-backed version in its Impl/:
      - `Impl.zeroWordList` Core/Impl/SimpleOpsDsl.lean:14-16;
      - `Impl.zeroWords_bind_eq` :17-47 (31-line proof);
      - `Impl.zeroWrites` :48-52.
      - Its `emit` calls the noinline loop `CPI.zeroWords` (LeanSVM/CPI.lean:427), and `zeroWords_bind_eq` proves it equal to the word list.
  - **What breaks:** percolator-lean #270 asks Ops 5 / 19 to switch from `Impl.zeroWrites` to lean-svm `zeroFillWrites`. That unrolls 122 stores (Op 5, 976 B) and 122 + 58 stores (Op 19, two arms): about 300 extra instructions in the Core ELF (inferred: one store per word).
    - The unrolled form is the faster one per call. Op 2's 58 explicit genesis stores (Core/Impl/InitOpsDsl.lean:224-243) measured −324..−342 CU against the loop it replaced, and Op 0 −156.
    - So both forms are needed.
  - **Change:**
    - Move `zeroWordList` + `zeroWords_bind_eq` + `zeroWrites` into lean-svm next to `zeroFillWrites` (e.g. as `zeroFillLoop`), with the same `_fits` / `apply_*` lemmas.
    - Let the caller pick unrolled or loop.
    - Downstream deletes Core/Impl/SimpleOpsDsl.lean:13-52 (40 lines of Impl, a 31-line proof among them).

### LV-09: DslCpiEffect §6 re-proves the Token-2022 unpack and the VerifiedCpiHandler2 SPL post lemmas for a generic index
- **Labels:** `dup`
- **Body** (all present at the pin):
  - `mirrorExecTransferChecked_tok22_core` DslCpiEffect.lean:934-1061 (128) has the same 16 premises and the same unpacked conclusion as `Token2022Transfer.mirrorExecTransferChecked_prep` Token2022Transfer.lean:116-195 (80, structure `MirrorTransferPrep` :62-113).
    - **Shared premises:** `hHand0`, `hAH`, `hAC`, `hAPriv`, `hASp`, `hALo`, `hAHi`, `hAbvA`, `hA0`–`hA3`, `hTok22`, `hExec`.
    - **Shared conclusion:** `buf = a − 344`; `sPrep` frames below / above; `inv` program / metas / infos; `token2022CpiHandler sPrep.mem inv = (0, proposedMem)`; post-mem writeback.
    - **Difference:** `tok22_core` takes raw `AccountView`s with `AccWindow` premises; `prep` takes `TxSlotBundle` slots.
    - Its only caller, `tok22_mirror_commit` (:1399, call at :1463), already has `b : TxSlotBundle` and `idx`. Percolator's `mirrorExecTransferChecked_ext_frame` (Verify/AbstractToken2022VaultCpi.lean:294) already calls `prep` this way.
    - **Change:** call `mirrorExecTransferChecked_prep (src := idx spl.src) …` and delete `tok22_core`.
  - F25: `spl_after_post_slots` DslCpiEffect.lean:759-806 (48) ≅ `VerifiedCpiHandler2.spl_after_post` VerifiedCpiHandler.lean:1068-1118 (51).
  - F36: `memStackOr_writeWords_dirty_gen` DslCpiEffect.lean:703-721 ≅ `VerifiedCpiHandler2.memStackOr_writeWords_dirty` VerifiedCpiHandler.lean:973-992.
  - **Change for F25 / F36:** the generic-`idx` version is the general statement. Restate the `VerifiedCpiHandler2` one as its `idx := id` instance and delete the Fin-2 proof bodies.
  - F12 (59) and F10 (64): `backward_spl_ok_slots` DslCpiEffect.lean:2018-2086 (69) ≅ `backward_spl2022_ok_slots` :2119-2195 (77). Their 5 wrappers are DslCpiEffect.lean:2089-2112 and :2198-2223, and DslCpiEffectExt.lean:275-305, :310-340, :343-369.
    - **Change:** one `backward_tok_ok_slots` parametric in the token model (`SplTransferCall` vs `.splTransfer2022`, which differ in the callee-admits lemma only), plus one wrapper per handler kind.
  - The review estimate for all of §6 (about −800) is not claimed here. Only the pairs above were matched by statement.

### LV-10: Small DSL twins (hand-repeated readers, widths and arities)
- **Labels:** `dup`
- **Body** (main; present at the pin unless marked). One row per cluster:
  - **DslPubkeyQuery field readers** (F11, 60 dup lines):
    - `pubkeyField` :112-138, `pubkeyFieldEqConst` :193-218, `pubkeyFieldIsZero` :222-247 and `pubkeyFieldNonZero` :250-275 are 4 hand-built `Query` records, each with its own `eval` / `bounded` / `valid`.
    - Likewise F29: `keyEqConst` :279-295, `keyIsZero` :298-314, `keyNonZero` :317-333.
    - **Change:** define the predicates as `Query` binds over `pubkeyField` / `Query.Key` (`(· == k) <$> pubkeyField i off`) and prove `eval` once. Measured cost: about −100.
  - **DslIxOpt readers** (F23 31, F50 12, F52 10):
    - `IxReader.optU16` :381-417, `optU32` :420-442, `optU64` :445-467 and `optPubkey` :470-518;
    - `ixOptU64_bounded` :96-117 ≅ `ixOptPubkey_bounded` :160-183;
    - `ixOptU64_eval` :121-140 ≅ `ixOptPubkey_eval` :185-204.
    - **Change:** one width-parametric `ixOptRead (w : Nat) (decode)` with its lemmas, and the 4 readers as instances.
  - **DslSpecN arities** (F21 34):
    - `unpack6` :114-135, `unpack7` :138-161 and `unpack8` :164-190;
    - `slot6` / `slot7` / `slot8` :31-58 with 22 `slotN_k` rfl lemmas :61-83 and `fin_cases_eq_slot6/7/8` :85-110.
    - Downstream copy: Percolator `Impl.slot6` Core/Impl/InitOpsDsl.lean:18-19.
    - **Change:** generate the arities with one command macro (the code must stay unrolled for codegen), so there is one hand-written source.
  - **`safeDistinct`** (F24, 29): `DslSpecN.VerifiedHandler2.safeDistinct` DslSpecN.lean:287-320 ≅ `DslSplForward.VerifiedCpiHandler2.safeDistinct` DslSplForwardBridge.lean:32-65.
    - **Change:** one lemma over `guardedRead specs distinct`, instantiated twice. Together with LV-03 it also covers NEv.
  - **`memReadBytes_4_writeU32_same`** (F31, exact; main only): DslPdaAndDelta.lean:103-132 = DslPdaQueryCore.lean:153-183.
    - **Change:** DslPdaQueryCore imports DslPdaAndDelta and deletes its copy.
  - **Vault delta** (F17, 47): `DslLedger.VerifiedCpiHandler2.splModel_vault_delta` DslLedger.lean:370-436 ≅ `DslLedgerExt.cpiEffect_spl2022_vault_delta` DslLedgerExt.lean:303-390.
    - **Change:** one theorem parametric in the token model.
  - **Bound target** (F35, 17): `DslCpiBind.CpiUpdate2.only_invokes_bound_target` :476-534 ≅ `VerifiedCpiHandler2.only_invokes_bound_target` :537-566.
    - **Change:** derive the VCH2 one through `VerifiedCpiHandler2.toCpiUpdate2`.
  - **Sysvar bounded** (F37, 17): `queryIxSysvarDataByte_bounded` DslIxSysvar.lean:525-549 ≅ `queryIxSysvarDataWord_bounded` :561-584.
    - **Change:** one width-parametric lemma.
  - **Plan prefixes** (F19, 36): `verify_plan_contract_prefix` DslPlanRefine.lean:218-248, `verify_plan_step_prefix` :255-285 and `entry_error_prefix` :289-310.
    - **Change:** prove step and error as corollaries of the contract prefix.

---

## Comments on existing issues

### C-269: comment on aeyakovenko/percolator-lean#269 (pin bump + adopt the pinned constructs): exact Core spots per construct
> **Exact spots for the #269 adoption list** (percolator-lean 73a8384, lean-svm pin 8e28b46).
>
> Each construct below is already at the pin, so items 1–5 are portable **without** the bump. Program text changes, so this lands with the next Core redeploy (new ids).
>
> 1. **#20 `ExactAccountSpec` / `withExactSizes`** (DslSubWordAndSize.lean:117 / :238).
>    - (a) 23 read lines re-check `Query.size == X.size` after the slot's `minSize` `AccountSpec` has already checked `size ≥ X.size`:
>      - Core/Impl/SimpleOpsDsl.lean:83, :84, :100, :101;
>      - Core/Impl/AdminOpsDsl.lean:81, :143, :144, :145;
>      - Core/Impl/InitOpsDsl.lean:103, :180, :181;
>      - Core/Impl/TradeDsl.lean:72-74, :181-184;
>      - Governance/Impl/Handlers.lean:74-75, :124-126.
>    - (b) Three places spell a whole account spec (writable → owner → size == → tag) by hand inside `Query` instead of using `specs`:
>      - Core/Impl/LiquidateDsl.lean:36-47 (12 lines, 3 accounts);
>      - Core/Impl/Withdraw.lean:125-133 (9 lines);
>      - `checkOwnedMagicQuery` Core/Impl/Cash.lean:40-44.
>    - Each becomes one `(slot, ExactAccountSpec …)` entry. The exact spec checks the size once and also removes the wrong-kind 100-vs-IAD flip (devnet smoke-b524fb4 class (a)).
> 2. **#23 `DslPubkeyQuery`:**
>    - `Impl.putPubkey` Core/Impl/SimpleOpsDsl.lean:53-54 = `DslPubkeyQuery.putPubkey` :444. The hand-split key writes InitOpsDsl.lean:135-138, :241-242 become 4 `putPubkey` calls.
>    - `Impl.readFieldKey` SimpleOpsDsl.lean:55-56 = `pubkeyField` :112.
>    - Op 16's `!pubkeyEq4 (← readFieldKey 1 off) Pubkey.zero` ×3 (SimpleOpsDsl.lean:115-117) → `pubkeyFieldNonZero 1 off` (:250).
> 3. **#21 `putU8`** (DslSubWordAndSize.lean:305) for the word-0 read-modify-writes:
>    - Op 16 status, SimpleOpsDsl.lean:107 + :120-121;
>    - Op 13 leg side, AdminOpsDsl.lean:200-202 + read :219.
>
>    This also deletes the byte-patch lemmas listed in PV-03 and `writeU64_clear_side_eq_writeU8` Verify/ClearDeadLegDslSpec.lean:271-320 (50).
> 4. **#28 `argByteAt`** (Query.lean:343) for u8 args read as masked u64s:
>    - Op 4, AdminOpsDsl.lean:84;
>    - Op 0, InitOpsDsl.lean:109 and :128-130 (`(hdr >>> 8 / 16 / 24) &&& 0xFF`).
> 5. **`DslSpecN.slot6`** (DslSpecN.lean:31) = `Impl.slot6` InitOpsDsl.lean:18-19. **`DslLoop.allSlotsPred`** (DslLoop.lean:216) over `Impl.pflLegsTable 0` (TradeDsl.lean) replaces Op 19's hand recursion `checkLegsFlatQuery` + `maxLegsNat` (SimpleOpsDsl.lean:57-64, 8 lines).
> 6. **After the bump:**
>    - drop the unroll lists at the 16 Core call sites (lean-svm LV-06 draft);
>    - drop AuditChecker.lean:62-140 allowlist rows for unused modules (lean-svm LV-07 draft: 21 of the 26 rows added in 7cfca10 have no use in program, Impl or Audit text).

### C-270: comment on aeyakovenko/percolator-lean#270 (Core ops hand-written in part)
> **Additions from the DSL-value pass** (percolator-lean 73a8384; CU from devnet A/B smoke-b524fb4, b524fb4 Core vs a989425 Core).
>
> 1. **Op 19 CU:** portfolio close +41 (C1 / C2 / C4 / C17: 1,259 vs 1,218), market close **+122** (C3.stranger-market 792 vs 670). Every close also logs `Program log: 0x0, 0x0, 0x0, 0x0, 0x0` (`event` at Core/Impl/SimpleOpsDsl.lean:195).
>
>    The "Op 19 → `VerifiedCloseHandlerSilent` (#35)" bullet is **not drop-in**. `VerifiedCloseHandlerSilent` (lean-svm DslCloseSilent.lean:34-43, main) has no `tombstoneOff` / `tombstone` / `tombstone_ne` fields and no `tombstone_last` / `tombstone_final_mem` lemmas, which `CloseWithTombstone` has (DslLifecycle.lean:556-581) and the #221 / #234 promises use. Gap filed as a comment on lean-svm #141.
> 2. **Ops 5 / 19 → lean-svm `zeroFillWrites` (#36):** that would unroll 122 / 122 + 58 stores. Keep the loop form until lean-svm ships it (LV-08).
> 3. **Op 0 / Op 2 genesis writes use raw offsets:**
>    - 7 zero stores in Op 0 (Core/Impl/InitOpsDsl.lean:133: `put 128 0 … put 80 0`);
>    - 37 zero stores in Op 2 (:225-239: `put 456 0 … put 96 0`) interleaved with named puts;
>    - 16 hand-split key-word stores (:135-138, :241-242).
>
>    The reader must check that 17 / 58 offsets tile 0..136 / 0..464 exactly once.
>
>    **Change:** `zeroFillWrites 0 (size / 8)` (unrolled, which keeps today's CU) followed by the named field puts and `putPubkey`, instead of hand-ordered raw offsets.
>
>    Measured: the explicit stores are why Op 2 is **−324..−342 CU** (M1 874 vs 1,214) and Op 0 −156 (Z1 5,344 vs 5,500) vs the hand-written loop. So keep them unrolled and change only the spelling.
> 4. **Op 2 stage 2 re-reads** (already in the Op 2 bullet; spots): Core/Impl/InitOpsDsl.lean:209-217 re-read the 9 args, `fundingCfg`, `maxFrontBps` and `nextMarketId` that stage 1 read at :183-188. :218-219 re-check `maxFrontBps ≤ BPS_DEN` (stage 1 :155).
> 5. **Verify, once Ops 0 / 2 / 13 are single declared handlers with an Audit `RefinesEv`:** delete the stage-run specs that the Audit proofs consume today:
>    - Verify/InitDexDslSpec.lean: `initDexCheck_spec` :299-429 (130), `writeWords_mem_disj` :542-572, `dex_writeWords_spec` :611-706 (96), `initDexWrite_spec` :710-800 (91);
>    - Verify/CreateMarketDslSpec.lean: `createMarketValidate_spec` :207-369 (161), `mkt_writeWords_spec` :373-451 (79), `createMarketInit_spec` :456-565 (109);
>    - Verify/ClearDeadLegDslSpec.lean: `clearClose_leg_writes` :371-404, `clearClose_writes_ctx` :406-481, `clearDeadLegClose_ctx` :484-727 (244);
>    - Verify/ClearDeadLegFwdSpec.lean: `clearDeadLegClose_fwd` :26-228 (203);
>    - Verify/PromiseCoreCranksFwd.lean: `op13_close_and_sync` :425-502.
>
>    Their consumers are Core/Proofs/AdminAndOracle.lean, LedgerNVHelpers.lean and WindDown.lean, and Verify/LedgerTraceInitDexAccounting.lean / PromiseCoreWaveHandlers*.lean. Re-prove those from the iff as Ops 4 / 5 / 16 / 19 do. #200 rule: statements stay, proofs change.

### C-279: comment on aeyakovenko/percolator-lean#279 (resolved-market sweep in 4 copies)
> **Verify proofs that exist only because Op 16's compute and `Kernels.sweepResolvedDust` are separate copies** (percolator-lean 73a8384; all added in 4289bb8):
> - Verify/AbstractSimpleSpecs.lean:
>   - `ResolveSweepBounds` :1104-1127 (24);
>   - `resolveDustSweep_stage1` :1217-1245 (29), `_stage2` :1247-1267 (21), `_stage3` :1269-1300 (32);
>   - `resolveDustSweepPure_eq_3stage` :1320-1376 (57);
>   - `resolveDustSweep_scalar_eq` :1378-1415 (38).
>   - These prove the branch-free Scalar compute (Core/Impl/SimpleOpsDsl.lean:123-146) equal to the kernel's 3 stages.
> - Verify/PromiseCoreWaveHandlersSimple.lean: `resolveDustSweep_pres` :568-656 (89), `resolveDustSweep_trace` :657-819 (163).
>
> With one sweep home used by both Op 16 and Op 17, the equality proofs (stage1..3, `_eq_3stage`, `_scalar_eq`: 177 lines) go. `_pres` / `_trace` are then stated once over that home.
>
> The CU side of the Op 16 sweep (+94..+221 per call, every arm on every call) is draft PV-01.

### C-280: comment on aeyakovenko/percolator-lean#280 (leg lookup ×5; Ops 13 / 17 search twice)
> **Measured cost and 3 more spots** (devnet A/B smoke-b524fb4, b524fb4 Core vs a989425 Core; spots at percolator-lean 73a8384).
> - **CU:**
>   - Op 17 is **+94 on every path**: Q1 haircut 717 vs 623; Q2 claim 651 / 715; Q4 last winner ×4 735..766.
>   - Op 13 is +20..+31: D2 pro-rata / snap / short +24 / +20 / +26; D5 +20; keeper +31; trade suite +20..+30.
> - **Op 17 re-reads after the DSL stage.** Core/TradeAndLiqOps.lean:254-255 re-read `Market.marketId` and re-run `findLegLoop`. `claimPayoutHandler` already read the market id (Core/Impl/AdminOpsDsl.lean:149) and found the slot (:150, `findLegIdx3`).
> - **Op 13 re-reads in the DSL stage what the hand-written prefix already read.**
>   - Core/Impl/AdminOpsDsl.lean:215-216 (market id + `findLegIdx2`) and :218-220 (`side`, leg word 0, `rawBasis`) repeat Core/TradeAndLiqOps.lean:203-204 and :209-210.
>   - The side-offset selection is written twice, in `read` (:221-223) and in `fields` (:232-234).
>   - The Verify lemma `settle_keeps_leg_meta` Verify/ClearDeadLegFwdSpec.lean:231-330 (100; also #298) exists only to show that the re-read after settle sees the same side / rawBasis.
> - **Verify lemmas that exist only for the second search:** `findLegLoop_congr` Verify/ClaimResolvedDslSpec.lean:831-872 (42), `findLegLoop_go` Verify/ClearDeadLegDslSpec.lean:729-759 (31).
>
> **Change, unchanged in shape:** carry `(slotIdx, side, rawB)` out of the prefix into the DSL stage with `VerifiedPostStage` (#37, lean-svm main), and delete the re-reads, the second search and the 3 lemmas above.

### C-291: comment on aeyakovenko/percolator-lean#291 (Core small dups)
> **More Core spec / helper copies from the DSL ports** (percolator-lean 73a8384).
> 1. **A third dex-spec copy.** `Impl.simpleDexSpec` Core/Impl/SimpleOpsDsl.lean:71-73 (`wr : Bool`) equals `Impl.dexSpec` TradeDsl.lean:27-32 and `adminDexSpec` AdminOpsDsl.lean:98-103 when `wr = true`. Op 5 uses `wr = false`: `{ dexSpec with writable := false }`.
> 2. **`Impl.freshPflSpec`** SimpleOpsDsl.lean:74-76 = `Impl.freshAccountSpec PflOff.size` InitOpsDsl.lean:26-31. `PortfolioHeader.magic` is at offset 0 (Layout.lean:180), so `tag := some (PortfolioHeader.magicOff, 0)` = `some (0, 0)`, with the same `errTag`.
> 3. **`Impl.isCanonicalTokenProg`** InitOpsDsl.lean:90-94 is a 4th spelling of the SPL-or-Token-2022 program check: `Kernels.checkTokenProg` Kernels.lean:58-59 (`checkTokenOr2022ProgWithErr`), `PercolatorVault.checkSplTokenProg` (#283) and `checkTokenProgQuery` Core/Impl/Withdraw.lean:19-47. → one `Query` check via `keyEqConst` (#23, pinned) in Core/Impl/Core.lean.
> 4. **Runtime-dead `distinct` pairs** next to the one already listed (Op 17 AdminOpsDsl.lean:140):
>    - Op 16 `[(0, 1)]` SimpleOpsDsl.lean:98 comes after `unpack2` (strict parse rejects dups);
>    - Op 19 `distinct := [(0, 2)]` SimpleOpsDsl.lean:162 comes after `CloseAccountAccs.unpack`, which already rejects dest = acc (`resolveDup dest 1`, marker 0 → 109).
>
>    Dropping them from NEv handlers needs a `safeDistinct` for `VerifiedHandlerNEv`. lean-svm has it only for `VerifiedHandler2` / `VerifiedHandlerN` (DslSpecN.lean:287, :324), which is lean-svm draft LV-03 (Ev twins).
>
> ELF change: new program ids at the next Core redeploy.

### C-ls141: comment on aeyakovenko/lean-svm#141 (close primitive gaps)
> **A third close gap: silent + tombstone.** These are two half-copies of one handler.
> - `CloseWithTombstone` (DslLifecycle.lean:556-581) has the tombstone fields and lemmas (`tombstone_last`, `tombstone_final_mem`), but its `event : … → Event` is mandatory. So every close logs `0x0 ×5` (+100 CU syscall). Percolator Op 19 measured +41 (portfolio) / +122 (market) CU vs its hand-written close (devnet A/B smoke-b524fb4).
> - `VerifiedCloseHandlerSilent` (DslCloseSilent.lean:34-43, main 73db0c3, #35) is silent but has no tombstone fields or lemmas.
> - Its `backward_ok` (:180-204) is a near-copy of `VerifiedCloseHandler.backward_ok` VerifiedCpiHandler.lean:598-627 (dupscan F49).
>
> **Change:** one close handler with `event : … → DeclEvent := silent` plus the tombstone fields (as `CloseWithTombstone` today), and `VerifiedCloseHandlerSilent` as its `abbrev`. Percolator Op 19 (Core/Impl/SimpleOpsDsl.lean:157-195) then keeps its tombstone promises and drops the log. The `dest := dupOf` ask above in this issue applies to the same structure.
