# DSL value: issue drafts (does the lean-svm DSL save audited lines?)

**Scope.** These drafts cover the measured cost of the Core DSL ports: Ops 5 / 16 / 19 (e2f19ca..4289bb8) and Wave 4, Ops 0 / 2 / 4 / 13 / 17 (1088277..b524fb4). They also cover lean-svm's own DSL duplication and the Verify transition slop.

**Revisions.** Static review only: git show / archive / grep on the read-only clones, nothing built.
- percolator-lean: `origin/main` 73a8384. Every Percolator `file:line` is at 73a8384, under `Percolator/`, unless a revision is named.
- lean-svm: Percolator's pin 8e28b46 (lake-manifest.json) and `origin/main` 2db81bb. Every lean-svm `file:line` is at main 2db81bb, under `LeanSVM/Verify/` unless another directory is given. Each draft says whether its spots also exist at the pin.

**Method.**
- LOC is non-blank, comment-stripped declaration spans: `dsl-sweep/tools/decls.py` over `audit-surface/audit_surface.py`.
- Duplicates come from `dsl-sweep/tools/dupscan.py`. It was run on lean-svm `LeanSVM/Verify` (non-Test) at main and at the pin, with the "must contain a Percolator decl" filter off. "Fn (k)" is a fuzzy cluster from the main run with k duplicated lines.
- CU deltas are quoted from the devnet A/B run `lean-devnet/smoke-b524fb4` (cu-table.txt), 2026-12-21:
  - new = b524fb4 Core, 128,640 B;
  - control = a989425 Core, 8f8b9266, 118,432 B.
  - The Core program files are identical b524fb4 → 73a8384, except a 3-line comment in SimpleOps.lean (checked by `diff` of Impl/*.lean, SimpleOps, TradeAndLiqOps, Kernels and Dispatch). 7cfca10 also added +6 instructions to Op 0's mint scan; that change is in lean-svm.
  - Any per-spot attribution of a CU delta is **inferred**. Only per-op totals were measured.

**Owner rules applied.**
- Each draft names exact declarations / lines, what is redundant about them, and the replacement.
- There are no line-count-only, umbrella or process drafts. Finding 5, the acceptance rule, is not a draft; its per-op spots are folded into the drafts below and its table is in COVERAGE.md.
- If an open issue already tracks the spot, the draft is a comment on that issue.

**ELF rule** (upgrade-rule memory): a draft that changes Core program text changes the ELF, so it needs new program ids at the next redeploy. Land it with the next planned Core redeploy, not alone.

**Breaking-name rule** (memory: svm, don't break downstream): a lean-svm draft that renames or retypes a public name that Percolator uses lists those names under "Breaking". The names must stay as aliases, and the downstream re-pin goes through percolator-lean #269.

**Counts.**
- New drafts: 20. That is 2 in percolator-lean (PV-01, PV-02) and 18 in lean-svm (LV-01..18).
- Comments on existing issues: 7. Six go on percolator-lean #269 / #270 / #279 / #280 / #291 / #298 and one on lean-svm #141.

---

## New drafts: aeyakovenko/percolator-lean

### PV-01: Op 16 ResolveMarket computes the full dust / orphan sweep on every call (+202..+221 CU on the common path)
- **Labels:** `enhancement` (ELF change: new program ids)
- **Body:**
  - **Measured** (devnet A/B, Core CU of Op 16, new b524fb4 vs control a989425):
    - Market resolved with `totPnl ≠ 0`, so the hand-written sweep was skipped: R16.resolve 460 vs 249 (**+211**); D6.resolve-W / -B / -Z +211 / +202 / +202.
    - `totPnl = 0`, all 8 {insuranceAuth, rewardRecipient, bufferAuth} set / unset cases S.IWB … S.iwb: +94..+141.
    - Rows whose state was not classified: C3.pre-resolve +163, deposits +160, payouts +128, trade +210, journey / withdraw +221.
  - **Spot:** `Impl.resolveMarketHandler` Core/Impl/SimpleOpsDsl.lean:97-154 (58 LOC).
  - **Hand-written baseline:** d622565 Core/SimpleOps.lean:279-298 (19 LOC). It makes 6 market writes, then calls `Kernels.sweepResolvedDust` (Core/Kernels.lean:120-159). That kernel's first line is `if (← Market.get_totalPosPnl mData) == 0 then`, so with `totPnl ≠ 0` it costs one load and one compare. Inside the sweep it also skips each zero bucket (`if dust > 0`, `if orphanIns > 0`, `if orphanBuf > 0`).
  - **What is redundant on the `totPnl ≠ 0` path:**
    - :110-117 make 19 loads that only the sweep uses: market `insurance` / `buffer` / `rewardAccrued` (3), the 4 Dex bucket words, and 3 stored keys × 4 words (12, plus 3 `pubkeyEq4`).
    - :123 sets `let sweep := totPnl == 0`; then :125-145 run 13 `Scalar.add` / `Scalar.sub` whose operands are all 0.
    - `f₁` (:147-149) rewrites the 4 Dex words unchanged, and `f₂` (:151-152) rewrites 4 market buckets unchanged. That is 8 stores that change no byte.
  - **Change:** two parts, and both are needed, because `BranchHandlerNEv`'s `read` is shared by both arms (DslBranch.lean:766-778: one `read`, then `cond` / `computeTrue` / `computeFalse`).
    - (a) Declare Op 16 as a `BranchHandlerNEv 2` with `cond := totPnl == 0` (lean-svm DslBranch, at the pin). The false arm's `fieldsFalse` writes only market `status`, `resolvedNum`, `resolvedDen` and `insFronted := 0`, and writes nil to the Dex. The true arm is today's sweep; make it the single sweep home of #279, shared with Op 17. This removes the 13 checked ops and 8 stores from the common path.
    - (b) Wrap the 19 sweep-only loads (:110-117) in `condQuery (totPnl == 0) (… reads …) (Query.pure zeros)`, using Percolator `Impl.condQuery` SimpleOpsDsl.lean:65-70 or lean-svm main `condQuery` DslCloseSilent.lean:439 (#36). This removes the loads from the common path.
    - `resolveMarket_refines_dispatch` (Core/Proofs/SimpleOpsDsl.lean:190) and the Audit `RefinesNEv` statement then move to the branch model; the #200 rule applies.
  - **Expected:** the common path returns to about the control's 249 CU. Measure the ELF delta: the branch duplicates the tail, while (b) adds one compare.
  - **Related:** #279 tracks the sweep in 4 copies (this is its runtime half). The C-279 comment covers the Verify equivalence proofs.

### PV-02: Op 4 UpdateOracle — `netDelta` tested 3× and a u8 argument read as a masked u64 (+13..+74 CU)
- **Labels:** `enhancement` (ELF change: new program ids)
- **Body:**
  - **Measured** (Core CU of Op 4, new vs control):
    - O1 empty snap **+13**, O24 price max +23;
    - O3 / O5 clamp +33 / +26;
    - O7 funding cap +65, O12 opposing flip +63, O15 down-opposing **+74**;
    - O18 premium decay +42.
    - Keeper path (adapter Crank → CPI Op 4): K1..K4 +24..+40, on a crank tx of 2.6k..3.4k CU under the keeper's 40k limit, so there is no keeper impact.
  - **Op 4's Impl is smaller than the hand-written code** it replaced: 94 → 76 LOC (4289bb8 Core/SimpleOps.lean:151-261 vs Core/Impl/AdminOpsDsl.lean:19-95 + Core/SimpleOps.lean:62-67). This is a CU spot, not a verbosity spot.
  - **Spots** (CU attribution per spot inferred):
    - Core/Impl/AdminOpsDsl.lean:66-72 test the same predicates repeatedly. `condScalar (netDelta > 0)` (:66), `condScalar (netDelta == 0)` twice (:67, :69), and `condScalar netLong` twice (:71, :72). The hand-written code skipped the whole side pay when `netDelta = 0` (4289bb8 Core/SimpleOps.lean:254-255).
    - Core/Impl/AdminOpsDsl.lean:84 reads the 1-byte `fundSign` as `((← Query.arg 9) &&& 0xFF).toUInt8`, a u64 load plus a mask.
    - Core/Impl/AdminOpsDsl.lean:85-90 read `maxMoveBps`, `fundingCfg`, `kLong`, `kShort` and `premiumEwma` on every call, including the empty snap and the rejects. The hand-written code read `maxMoveBps` / `fundingCfg` only on the non-empty arm (4289bb8 SimpleOps.lean:214, :220).
  - **Change:**
    - Replace :66-72 with one `condScalar (netDelta == 0) (Scalar.pure (kL, kS)) (do let dK ← checkedMul …; let g ← …; let l ← …; …)` whose false arm returns both new k values.
    - Read `fundSign` with `Query.argByteAt 9` (lean-svm Query.lean:343, #28, at the pin).
    - Keep the eager reads at :85-90. Making them lazy needs one `condQuery` per field, which costs more lines than the few CU it saves.

---

## New drafts: aeyakovenko/lean-svm

Label `dup` (create on filing) unless marked `dsl-primitive`.

### LV-01: `DslSplSelfAuth*` (6 files, main only) is a renamed copy of `DslSplForward*`
- **Labels:** `dup`
- **Body:**
  - #128 item 34 (73db0c3) added self-authority (`auth = src`) TransferChecked forward / iff as 6 new files, 3,394 raw lines:
    - DslSplSelfAuth.lean (521), DslSplSelfAuth2022.lean (473), DslSplSelfAuthCall.lean (766), DslSplSelfAuthCore.lean (605), DslSplSelfAuthV1.lean (549), DslSplSelfAuthV1Iff.lean (480).
    - None of these files is at Percolator's pin 8e28b46, so no downstream user names them yet (no breaking names).
  - **Copies** (the duplicated lines sum to about 1,600):
    - F0 (315): `token2022_ata170_callee_admits` DslSplForward2022.lean:196-570 ≅ `token2022_ata170_selfAuth_callee_admits` DslSplSelfAuth2022.lean:100-470.
    - F1 (257): `splCall_run_fwd_v1` / `_2022` DslSplForwardCall.lean:258-401 / :429-613 ≅ `splCall_run_fwd_v1_selfAuth` / `_2022_selfAuth` DslSplSelfAuthCall.lean:415-530 / :534-692.
    - F2 (235): `verifiedCpiEffect_spl2022_iff` DslSplForward.lean:510-739 ≅ `verifiedCpiEffect_splDyn_selfAuth_iff` DslSplSelfAuth.lean:24-260 and `verifiedCpiHandler2_spl_selfAuth_iff` DslSplSelfAuthV1Iff.lean:249-427.
    - F3 (183): `tokenTransferCheckedSigned_fwd_core` DslSplForwardSigned.lean:199-416 ≅ `…_selfAuth_fwd_core` DslSplSelfAuthV1.lean:109-319.
    - F4 (127): `mirrorExecTransferChecked_fwd` DslSplForwardCore.lean:536-744 ≅ `…_selfAuth_fwd` DslSplSelfAuthCore.lean:347-602. The statements differ only in `TransferViewsGeom` vs `TransferViewsGeomSelfAuth` and in `hA3 : … = auth` vs `= src`.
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
  - **Single home:** DslSplForward*, with the authority as a parameter, `auth : AuthRole := .separate (i : ι) | .self`. `TransferViewsGeom.nodup` covers [src, mint, dst], plus `auth` when `.separate`. The 4th account-info pointer is `src` when `.self`.
  - **Change:**
    - Restate each DslSplForward* theorem over `AuthRole`, and make each `*_selfAuth*` name a one-line `.self` instance.
    - Delete the 6 files' proof bodies.
    - Do it before Percolator adopts #34 via percolator-lean #269.

### LV-02: `UpdateEv` / `VerifiedHandlerEv` (DslEvent) duplicate `Query.Update` / `VerifiedHandler` except for the event type
- **Labels:** `dup`
- **Body:** present at the pin.
  - `UpdateEv` DslEvent.lean:92-247 (133 LOC) and `VerifiedHandlerEv` :254-372 (104) mirror `Query.Update` (QueryUpdate.lean:17-266) and `VerifiedHandler` (VerifiedHandler.lean:614-762). The only field difference is `event : α → UInt64 → β → DeclEvent` (DslEvent.lean:97, :262) vs `… → Event` (VerifiedHandler.lean:622).
  - **Twins:**
    - F5 `UpdateEv.performs` DslEvent.lean:152-171 ≅ `Update.performs` QueryUpdate.lean:68-89;
    - F30 `UpdateEv.verifySlots` DslEvent.lean:199-247 ≅ `Update.verifySlots` QueryUpdate.lean:122-162;
    - F9 `VerifiedHandlerEv.backward_ok` DslEvent.lean:315-338 ≅ VerifiedHandler.lean:680-701;
    - F27 `backward_ok_prefix` DslEvent.lean:340-354 ≅ VerifiedHandler.lean:881-895;
    - F15 `verify_prefix` DslEvent.lean:356-372 ≅ VerifiedHandler.lean:747-762.
  - **Change:**
    - Make `Update.event` / `VerifiedHandler.event` a `DeclEvent`, with always-log handlers passing `some e`.
    - Prove `performs` / `verifySlots` / `backward_ok` / `backward_ok_prefix` / `verify_prefix` once, and delete the DslEvent copies (about −230 LOC).
  - **Breaking:** percolator-lean 73a8384 uses `VerifiedHandlerEv` 64×, `toUpdateEv` 92×, `UpdateEv` 21× (e.g. Core/Impl/*Dsl.lean handler types, Core/Proofs/SimpleOpsDsl.lean:87 `toUpdateEv.Bounded`, and the Audit `RefinesEv` abbrev Core/Audit/Withdraw.lean:51).
    - Keep `VerifiedHandlerEv` / `UpdateEv` as `abbrev`s.
    - Keep `VerifiedHandlerEv.toUpdateEv`, `.run`, `.model`, `.bounded`, `.safe` and `UpdateEv.run` as alias defs / theorems with the old names.
    - Keep `unroll_handler`'s emitted normal form unchanged; check that Percolator's 12 ELFs are byte-identical.

### LV-03: `UpdateNEv` / `VerifiedHandlerNEv` (DslMultiWrite) duplicate `UpdateN` / `VerifiedHandlerN` except for the event type
- **Labels:** `dup`
- **Body:** present at the pin.
  - `UpdateNEv` DslMultiWrite.lean:611-751 (124) and `VerifiedHandlerNEv` :756-887 (118) mirror `UpdateN` :277-427 (146) and `VerifiedHandlerN` :430-571 (125). The field difference is `event : … → DeclEvent` (:616, :764) vs `… → Event` (:282, :438).
  - **Twins:**
    - F5 `performs` :328-349 ≅ :669-689;
    - F8 `verifySlots` :371-414 ≅ :704-751;
    - F20 `safe` :453-468 ≅ :784-798;
    - F9 `backward_ok` :476-497 ≅ :810-833;
    - F15 `verify_prefix` :533-547 ≅ :850-865.
  - **Missing on the NEv side:** `DslSpecN.VerifiedHandlerN.safeDistinct` (DslSpecN.lean:324, #24 / #29) exists for `VerifiedHandlerN` only. Percolator's NEv handlers therefore keep runtime `distinct` checks that their strict unpack already makes: Core/Impl/AdminOpsDsl.lean:140 and Core/Impl/SimpleOpsDsl.lean:98.
  - **Change:**
    - Make `UpdateN.event : … → DeclEvent`.
    - Prove the 5 theorems once; NEv handlers then get `safeDistinct`.
    - Delete :611-887 (about −240 LOC).
  - **Breaking:** percolator-lean uses `VerifiedHandlerNEv` 54×, `toUpdateNEv` 51×, `UpdateNEv` 8×:
    - handler types in Core/Impl/SimpleOpsDsl.lean / AdminOpsDsl.lean;
    - `RefinesNEv` Core/Audit/Withdraw.lean:54;
    - Core/Proofs/SimpleOpsDsl.lean:132;
    - the unroll lists Core/TradeAndLiqOps.lean:231-233 / :249-251.

    Keep `VerifiedHandlerNEv` / `UpdateNEv` as `abbrev`s, and keep `mk2..mk4`, `toUpdateNEv`, `run` and `UpdateNEv.run` as aliases.

### LV-04: `BranchUpdateNEv` / `BranchHandlerNEv` (DslBranch) duplicate `BranchUpdateN` / `BranchHandlerN` except for the event type
- **Labels:** `dup`
- **Body:** present at the pin.
  - `BranchUpdateNEv` DslBranch.lean:584-761 (162) and `BranchHandlerNEv` :766-911 (134) mirror `BranchUpdateN` :123-335 (191) and `BranchHandlerN` :341-564 (192). The field difference is `eventTrue` / `eventFalse : … → DeclEvent` (:592-593, :777-778) vs `… → Event` (:131-132, :352-353).
  - **Twins:**
    - F5 `performs` :219-251 ≅ :678-706;
    - F8 `verifySlots` :277-320 ≅ :714-761;
    - F20 `safe` :373-398 ≅ :799-821;
    - F9 `backward_ok` :433-459 ≅ :841-869;
    - F27 `backward_ok_prefix` :468-483 ≅ :871-886;
    - F15 `verify_prefix` :502-516 ≅ :888-902.
  - **Change:** make the base events `DeclEvent`, turn the Ev names into `abbrev`s, and delete :584-911 (about −296 LOC).
  - **Breaking:** none in percolator-lean. A per-name grep at 73a8384 finds 0 uses of `BranchHandlerN`, `BranchHandlerNEv`, `BranchUpdateN` and `BranchUpdateNEv`; Percolator reaches them only through the `unroll_branch` macro table.

### LV-05: `BranchHandlerN` re-proves the `VerifiedHandlerN` chain; it is `VerifiedHandlerN` over `β₁ ⊕ β₂`
- **Labels:** `dup`
- **Body:** present at the pin.
  - `BranchUpdateN` DslBranch.lean:123-335 (191) + `BranchHandlerN` :341-564 (192) re-prove the chain of `UpdateN` / `VerifiedHandlerN` (DslMultiWrite.lean:277-571):
    - F5 `performs` DslBranch.lean:219-251 ≅ DslMultiWrite.lean:328-349;
    - F8 `verifySlots` :277-320 ≅ :371-414;
    - F20 `safe` :373-398 ≅ :453-468;
    - F9 `backward_ok` :433-459 ≅ :476-497;
    - F15 `verify_prefix` :502-516 ≅ :533-547.
  - **Change:**
    - Define `BranchHandlerN k ι len α β₁ β₂ := VerifiedHandlerN k ι len α (β₁ ⊕ β₂)`, with `compute := fun a s => if cond a s then .inl <$> computeTrue a s else .inr <$> computeFalse a s`, `fields i a s := Sum.elim (fieldsTrue i a s) (fieldsFalse i a s)`, and events likewise.
    - Keep only the branch corollaries `PostSpec.on_true` / `on_false` and the `condWrites` / `whenWrites` / `appendWrites` / `condScalar` kit (DslBranch.lean:21-120).
    - Delete the rest of :123-564 (about −300 LOC).
  - **Breaking:** none in percolator-lean (0 uses, see LV-04). Percolator draft PV-01 would be the first user.

### LV-06: Every `unroll_*` front end has its own hand-kept unfold table, so downstream call sites list lean-svm internals; `collectDslDecls` already collects them
- **Labels:** `dup`
- **Body:**
  - **Hand tables (main):**
    - `unrollBaseDecls` DslEvent.lean:442-463 (`unroll_handler` :518-528);
    - `unroll_branch` DslBranch.lean:917-933;
    - `unroll_multi` DslMultiWrite.lean:893-907;
    - `unroll_post_stage` DslPostStage.lean:570;
    - `unroll_trail_matcher` DslTrailAndMatcher.lean:690;
    - `unrollLoopDecls` DslLoop.lean:662-681;
    - `entryExtraDecls` / `entryBaseDecls` DslGenericEntry.lean:150 / :188.
    - The tables are not closed under each other. `unroll_branch` lacks the DslMultiWrite NEv names and the DslLoop names, so a caller that mixes them lists those by hand.
  - **Automatic collector:** `collectDslDecls` DslGenericEntry.lean:217-240 already walks the term and collects every non-recursive DSL-carrier definition. Only `unroll_entry` / `unroll_entry_flat` (:333-354) use it.
  - **Downstream cost (percolator-lean 73a8384, audited program text):** 16 call sites, 55 lines, 119 hand-listed names, 26 of them lean-svm internals.
    - Core/TradeAndLiqOps.lean:227-234 (Op 13) and :244-252 (Op 17) each list `DslLoop.findMapList`, `DslLoop.queryFail`, `Query.branch`, `VerifiedHandlerNEv.run`, `.toUpdateNEv`, `UpdateNEv.run` and `wordStoresN` under `unroll_branch`.
    - Core/SimpleOps.lean:95-102 (Op 19) lists `CloseWithTombstone.run`, `.toCloseHandler`, `VerifiedCloseHandler.run`, `.toClose`, `Query.Close.run`, `.tail`, `writesSnoc` and `condWrites`.
    - The other sites: Core/SimpleOps.lean:22-24, :41-42, :48-51, :53-54, :64-66, :72-73, :83-84, :109, :113; Core/Impl/TradeDsl.lean:156-160, :234-236; Core/Impl/LiquidateDsl.lean:69, :74.
  - **Change:**
    - `unroll_handler` calls `collectDslDecls` on its term and unions one base table: merge the 7 tables, or tag the internals `@[dsl_unfold]`.
    - The other `unroll_*` front ends become aliases, and the list argument stays optional for recursive user helpers.
    - Downstream, the 16 sites drop their lists (55 → 16 lines).
  - **Breaking:** the macro names stay. The emitted `Eq.refl` body must be unchanged, which holds if the unfold set is a superset of today's. Check that Percolator's 12 ELFs are byte-identical with strict certify + `cmp`.

### LV-07: `Svm.Decl` imports every DSL extension; downstream Audit allowlists grow for modules they never use
- **Labels:** `dup`
- **Body:**
  - **Spots:**
    - Svm/Decl.lean:6-32 imports 27 Dsl / Simd modules. The import list is the same at the pin and at main.
    - Svm/DeclExt.lean (main, 73db0c3) gates only the 3 newest modules: DslSplSelfAuth, DslCpiPostCheck, DslCloseSilent.
    - Downstream: percolator-lean AuditChecker.lean:62-140 `auditedSdkReachMods` had to add 26 modules in 7cfca10 (`git diff b524fb4 7cfca10 -- Percolator/AuditChecker.lean`). At 73a8384, 21 of those 26 have no identifier use in Percolator program, Impl or Audit text:
      - DslCpiBind, DslCpiEffectExt, DslCpiTraceErr, DslFeeds, DslFeedsChainlink, DslIxOpt, DslIxSysvar, DslLedgerExt, DslLiveness;
      - DslPdaAndDelta, DslPlanRefine, DslPubkeyQuery, DslSpecN;
      - DslSplForward, DslSplForwardCore, DslSplForwardBridge, DslSplForwardCall;
      - DslSubWordAndSize, DslTrailAndMatcherExt, Simd0460, Simd0460Bridge.
  - **Change:**
    - **Keep in `Svm.Decl`** the handler kit: Query, VerifiedHandler, VerifiedCpiHandler, DslArith, DslEvent, DslLoop, DslMultiWrite, DslBranch, DslLifecycle, DslLedger, DslCpiEffect, DslTrailAndMatcher (Percolator Op 11), and DslGenericEntry together with DslCpiEffectExt, which DslGenericEntry imports. DslSubWordAndSize / DslPubkeyQuery / DslIxOpt are self-contained and can stay too, since Percolator is asked to adopt them (#269).
    - **Move to `Svm.DeclExt`** or per-feature modules: DslFeeds, DslFeedsChainlink, DslIxSysvar, DslLiveness, DslLedgerExt, DslCpiTraceErr, DslCpiBind, DslPlanRefine, Simd0460Bridge, DslSplForward*, DslTrailAndMatcherExt, DslPdaAndDelta, and DslSpecN, which imports DslSplForwardCore / Bridge.
    - Import closure checked: none of the kept modules imports a moved one.
  - **Breaking:** a downstream Impl file that relies on a moved module through `Svm.Decl` must import it explicitly. Percolator's only cases would be `DslSpecN` (`slot6` / `unpack6`, not used yet) and `DslSplForward*` (not used yet).

### LV-08: `zeroFillWrites` (#36) unrolls one store per word; ship the loop-backed form next to it
- **Labels:** `dsl-primitive`
- **Body:** main only.
  - DslCloseSilent.lean:301-303 defines `zeroFillWrites startOff n next` as `n` nested `Writes.put … 0`, which emits `n` stores.
  - Percolator keeps a loop-backed form in its own Impl/:
    - `Impl.zeroWordList` Core/Impl/SimpleOpsDsl.lean:14-16;
    - `Impl.zeroWords_bind_eq` :17-47, a 31-line proof;
    - `Impl.zeroWrites` :48-52, whose `emit` calls the noinline loop `CPI.zeroWords` (LeanSVM/CPI.lean:427), with `zeroWords_bind_eq` as the `valid` proof.
  - percolator-lean #270 asks Ops 5 / 19 to switch to `zeroFillWrites`. That would unroll 122 stores (Op 5, 976 B) and 122 + 58 stores (Op 19, two arms), about 300 more Core instructions (inferred: one store per word).
  - Neither form is always better. Ops 0 / 2 now use explicit unrolled stores (Core/Impl/InitOpsDsl.lean:132-139, :224-243), and those whole ops measured −156 / −324..−342 CU against the hand-written `zeroWordsRun` loop. Some of that is attributed to the stores (inferred).
  - **Change:**
    - Move `zeroWordList` + `zeroWords_bind_eq` + `zeroWrites` into lean-svm next to `zeroFillWrites` (e.g. as `zeroFillLoop`), with matching `_fits` / `apply_*` lemmas, and let the caller choose.
    - Downstream, delete Core/Impl/SimpleOpsDsl.lean:13-52 (40 lines of Impl, including the 31-line proof).

### LV-09: DslCpiEffect §6 re-proves the Token-2022 unpack and the VerifiedCpiHandler2 SPL post lemmas for a generic index
- **Labels:** `dup`
- **Body:** present at the pin.
  1. **Token-2022 unpack.** `mirrorExecTransferChecked_tok22_core` DslCpiEffect.lean:934-1061 (128, private) and `Token2022Transfer.mirrorExecTransferChecked_prep` Token2022Transfer.lean:116-195 (80, structure `MirrorTransferPrep` :62-113) unpack the same call.
     - **Shared premises (14):** `hHand0`, `hAH`, `hAC`, `hAPriv`, `hASp`, `hALo`, `hAHi`, `hAbvA`, `hA0`–`hA3`, `hTok22`, `hExec`.
     - **Shared conclusion:** `buf = a − 344`; the `sPrep` below / above frames; the `inv` program / metas / infos; `token2022CpiHandler sPrep.mem inv = (0, proposedMem)`; the post-mem writeback.
     - **Differences:**
       - `prep` takes `nd : ∀ i, b.nonDup i` but uses it only for the 4 info slots (Token2022Transfer.lean:161) and the token slot (:180).
       - `tok22_core` also concludes the infos' `dataLen` readback (`∀ info ∈ inv.infos, memReadU64 sPrep.mem (info.infoPtr + 16) = info.dataLen`).
     - **Change:**
       - Weaken `prep`'s `nd` to those 5 slots and add the `dataLen` readback as a `MirrorTransferPrep` field.
       - `tok22_mirror_commit` (:1399; its `hNd` covers `idx j` for every role) then calls `prep` at :1463, and `tok22_core` is deleted.
       - Percolator's `mirrorExecTransferChecked_ext_frame` (Verify/AbstractToken2022VaultCpi.lean:294) already uses `prep`, so it gains a weaker premise and nothing breaks.
  2. **SPL post lemmas.**
     - F25: `spl_after_post_slots` DslCpiEffect.lean:759-806 (48) ≅ `VerifiedCpiHandler2.spl_after_post` VerifiedCpiHandler.lean:1068-1118 (51).
     - F36: `memStackOr_writeWords_dirty_gen` DslCpiEffect.lean:703-721 ≅ `VerifiedCpiHandler2.memStackOr_writeWords_dirty` VerifiedCpiHandler.lean:973-992.
     - **Change:** the generic-`idx` version is the general one. Prove the `VerifiedCpiHandler2` version as its `idx := id` instance (callers: VerifiedCpiHandler.lean:1185, QueryCpiUpdateWitness.lean:330).
  3. **SPL vs Token-2022 backward theorems.**
     - F12 (59): `backward_spl_ok_slots` DslCpiEffect.lean:2018-2086 (69) ≅ `backward_spl2022_ok_slots` :2119-2195 (77).
     - F10 (64): their 5 wrappers DslCpiEffect.lean:2089-2112, :2198-2223 and DslCpiEffectExt.lean:275-305, :310-340, :343-369.
     - **Change:** one theorem parametric in the token model, plus one wrapper per handler kind.
  - **Breaking:** none. All of this is private or lean-svm-internal (0 Percolator uses of `tok22_core` / `_slots`).
  - The review estimate for §6 (about −800) is not claimed; only the pairs above were matched by statement.

### LV-10: DslPubkeyQuery builds each key predicate as its own `Query` record
- **Labels:** `dup`
- **Body:** present at the pin.
  - F11 (60): `pubkeyField` DslPubkeyQuery.lean:112-138, `pubkeyFieldEqConst` :193-218, `pubkeyFieldIsZero` :222-247 and `pubkeyFieldNonZero` :250-275. Each is a hand-built `Query` with its own `run` / `eval` / `bounded` / `valid`.
  - F29 (24): `keyEqConst` :279-295, `keyIsZero` :298-314 and `keyNonZero` :317-333.
  - F39 (15): `argPubkey` :141-163 ≅ `argPubkeyAt` :166-187. They are the same reader; `argPubkey` adds the static `fit` / `hL` bounds.
  - **Change:**
    - Define the 3 field predicates as `Query.bind (pubkeyField i off) (fun k => pure (k == c))`, and the key ones likewise over `Query.Key`.
    - Make `argPubkey o := argPubkeyAt o` with the bound lemma separate.
    - Their `eval` lemmas then follow from `pubkeyField`'s.
  - Downstream: Percolator does not use these yet (#269 asks it to).

### LV-11: DslIxOpt / DslIxSysvar write one reader and one lemma set per width
- **Labels:** `dup`
- **Body:** present at the pin.
  - F23 (31): `IxReader.optU16` DslIxOpt.lean:381-417, `optU32` :420-442, `optU64` :445-467 and `optPubkey` :470-518.
  - F50 / F52: `ixOptU64_bounded` :96-117 ≅ `ixOptPubkey_bounded` :160-183, and `ixOptU64_eval` :121-140 ≅ `ixOptPubkey_eval` :185-204.
  - F37 (17): `queryIxSysvarDataByte_bounded` DslIxSysvar.lean:525-549 ≅ `queryIxSysvarDataWord_bounded` :561-584.
  - **Change:**
    - One width-parametric `ixOptRead (w : Nat) (decode : ByteArray → Nat → τ)` with its `bounded` / `eval` lemmas, and the 4 readers as instances.
    - The same for the sysvar data reads.

### LV-12: DslSpecN spells out arities 6 / 7 / 8 three times
- **Labels:** `dup`
- **Body:** present at the pin.
  - F21 (34): `unpack6` DslSpecN.lean:114-135, `unpack7` :138-161 and `unpack8` :164-190.
  - `slot6` / `slot7` / `slot8` :31-58, with 21 rfl lemmas `slotN_k` :61-83 and `fin_cases_eq_slot6/7/8` :85-110.
  - The same pattern exists for `slot2..5` (DslEvent.lean:385-410) and `vec1..4` (DslBranch.lean:523-525, DslMultiWrite.lean:552-554).
  - **Change:** the code must stay unrolled for codegen, so generate `slotN` / `unpackN` / `slotN_k` / `fin_cases_eq_slotN` for n = 1..8 from one `macro` / `elab` command. Then one hand-written source is audited instead of 3–4 copies per family.
  - Downstream copy: Percolator `Impl.slot6` Core/Impl/InitOpsDsl.lean:18-19 (see C-269).

### LV-13: `safeDistinct` proved twice, for VerifiedHandler2 and VerifiedCpiHandler2
- **Labels:** `dup`
- **Body:** present at the pin.
  - F24 (29): `DslSpecN.VerifiedHandler2.safeDistinct` DslSpecN.lean:287-320 ≅ `DslSplForward.VerifiedCpiHandler2.safeDistinct` DslSplForwardBridge.lean:32-65.
  - **Change:** one lemma over `guardedRead specs errAlias distinct read` (both handlers' read stage), instantiated twice. LV-03 then extends it to the NEv handlers.

### LV-14: `memReadBytes_4_writeU32_same` is an exact copy
- **Labels:** `dup`
- **Body:** main only.
  - The theorem appears at DslPdaAndDelta.lean:103-132 and again at DslPdaQueryCore.lean:153-183, the second added with #19 Query PDA.
  - **Change:** DslPdaQueryCore imports DslPdaAndDelta, or both import a shared byte-lemma module (see lean-svm #151), and the copy is deleted.

### LV-15: Vault delta proved separately for SPL and Token-2022
- **Labels:** `dup`
- **Body:** present at the pin.
  - F17 (47): `DslLedger.VerifiedCpiHandler2.splModel_vault_delta` DslLedger.lean:370-436 (67) ≅ `DslLedgerExt.cpiEffect_spl2022_vault_delta` DslLedgerExt.lean:303-390 (88).
  - **Change:** one theorem parametric in the token model, as LV-09 item 3 asks for `backward_*_ok_slots`. Both callers become instances.

### LV-16: `only_invokes_bound_target` proved twice in DslCpiBind
- **Labels:** `dup`
- **Body:** present at the pin.
  - F35 (17): `CpiUpdate2.only_invokes_bound_target` DslCpiBind.lean:476-534 ≅ `VerifiedCpiHandler2.only_invokes_bound_target` :537-566.
  - **Change:** derive the `VerifiedCpiHandler2` version from the `CpiUpdate2` one through `VerifiedCpiHandler2.toCpiUpdate2` (VerifiedCpiHandler.lean:273), since `run` is defined through it.

### LV-17: DslPlanRefine proves 3 prefix theorems with the same skeleton
- **Labels:** `dup`
- **Body:** present at the pin.
  - F19 (36): `VerifiedTailHandler.verify_plan_contract_prefix` DslPlanRefine.lean:218-248, `verify_plan_step_prefix` :255-285 and `entry_error_prefix` :289-310.
  - **Change:** prove `verify_plan_step_prefix` and `entry_error_prefix` as corollaries of `verify_plan_contract_prefix`, or factor out the shared prefix-run lemma.

### LV-18: Exact-size accounts — `ExactAccountSpec` checks the size after the tag and exists only for VH / VHEv / VCH2
- **Labels:** `dsl-primitive`
- **Body:** #128 item 20 follow-up; present at the pin.
  - **Problem 1 (order).** `AccountSpec.check` (VerifiedHandler.lean:366-380) runs writable → signer → owner → `size ≥ minSize` → magic → tag. Both #20 forms add the exact bound **after** that:
    - `ExactAccountSpec.check` = `toAccountSpec.check >>= checkMax` (DslSubWordAndSize.lean:154-155);
    - `withExactSizes*` prepend `requireExactSizes` to `read`, which runs after `checkSpecs` (:238-284).
    - So a larger program-owned account of the wrong kind still fails the tag with 100, not `InvalidAccountData` as the hand-written code did. This is the single-fault flip that devnet smoke-b524fb4 measured in class (a) on Ops 2 / 4 / 5 / 16 / 17.
  - **Problem 2 (coverage).** Only `VerifiedHandler` / `VerifiedHandlerEv` / `VerifiedCpiHandler2` get a `withExactSizes*`. NEv, Branch, Close and raw-`guardedRead` users have no exact-size form.
  - **Downstream spots** (percolator-lean 73a8384):
    - 23 read lines re-check `Query.size == X.size` after the slot's `minSize` spec:
      - Core/Impl/SimpleOpsDsl.lean:83-84, :100-101;
      - Core/Impl/AdminOpsDsl.lean:81, :143-145;
      - Core/Impl/InitOpsDsl.lean:103, :180-181;
      - Core/Impl/TradeDsl.lean:72-74, :181-184;
      - Governance/Impl/Handlers.lean:74-75, :124-126.
    - 3 places spell a whole account check by hand in `Query`:
      - Core/Impl/LiquidateDsl.lean:36-47 (12 lines);
      - Core/Impl/Withdraw.lean:125-133 (9 lines);
      - `checkOwnedMagicQuery` Core/Impl/Cash.lean:40-44.
  - **Change:**
    - Add `maxSize : Option UInt64` (or `exact : Bool`) to `AccountSpec` itself and check it in `AccountSpec.check` together with `minSize`, before magic / tag.
    - Every handler kind then gets exact sizes from its `specs`, and the wrong-kind error returns to `InvalidAccountData`.
    - Downstream, the 23 lines go and the 3 hand checks become `specs` entries.
  - **Breaking:** adding a defaulted field to `AccountSpec` keeps existing `{ … }` literals compiling. Percolator's `specs` change only where it opts in.

---

## Comments on existing issues

### C-269: comment on aeyakovenko/percolator-lean#269 (pin bump + adopt the pinned constructs): exact Core spots per construct
> **Exact spots for the #269 adoption list** (percolator-lean 73a8384, lean-svm pin 8e28b46). Items 1–4 use constructs already at the pin, so they are portable without the bump. Program text changes, so this lands with the next Core redeploy (new ids).
>
> 1. **#23 `DslPubkeyQuery`:**
>    - `Impl.putPubkey` Core/Impl/SimpleOpsDsl.lean:53-54 = `DslPubkeyQuery.putPubkey` (DslPubkeyQuery.lean:444).
>    - The hand-split key-word writes Core/Impl/InitOpsDsl.lean:135-138 and :241-242 become 4 `putPubkey` calls.
>    - `Impl.readFieldKey` SimpleOpsDsl.lean:55-56 = `pubkeyField` (:112).
>    - Op 16's `!pubkeyEq4 (← readFieldKey 1 off) Pubkey.zero` ×3 (SimpleOpsDsl.lean:115-117) → `pubkeyFieldNonZero 1 off` (:250).
> 2. **#21 `putU8`** (DslSubWordAndSize.lean:305; it takes the original word, so the word-0 read stays):
>    - Op 16 status: the RMW at SimpleOpsDsl.lean:120-121 (read :107 stays);
>    - Op 13 leg side: AdminOpsDsl.lean:200-202 (read :219 stays).
>
>    Its readback / frame lemmas (`putU8_read_self` :511, `putU8_read_other_byte` :517, `putU8_preserves_other_*` :644-670) state the facts that these Verify byte-patch lemmas prove by hand:
>    - `writeU64_patch_byte4` Verify/AbstractSimpleSpecs.lean:1446-1521 (76), `u32_write_self` :1417-1444 (28), `writeU64_magic_zero_eq_u32` :462-505 (44);
>    - `writeU32_readU32_self` Verify/PromiseCoreWindDownFwd.lean:394-421 (28), `writeU64_readU64_self` :423-442 (20);
>    - `writeU64_clear_side_eq_writeU8` Verify/ClearDeadLegDslSpec.lean:271-320 (50).
>
>    Check each against the `putU8` lemma before deleting it.
> 3. **#28 `argByteAt`** (Query.lean:343) for u8 arguments read as masked u64s:
>    - Op 4: AdminOpsDsl.lean:84 (see also PV-02);
>    - Op 0: InitOpsDsl.lean:109 and :128-130 (`(hdr >>> 8 / 16 / 24) &&& 0xFF`).
> 4. **Two more pinned replacements:**
>    - `DslSpecN.slot6` (DslSpecN.lean:31) = `Impl.slot6` InitOpsDsl.lean:18-19.
>    - `DslLoop.allSlotsPred` (DslLoop.lean:216) over `Impl.pflLegsTable 0` could replace Op 19's hand recursion `checkLegsFlatQuery` + `maxLegsNat` (SimpleOpsDsl.lean:57-64, 8 lines). Untested: `allSlotsPred` is not yet used under `unroll_handler` anywhere, so check that it unrolls and compiles before switching.
> 5. **Not portable as delivered:** the exact-size re-checks (23 lines + 3 hand-spelled account checks). `withExactSizes*` checks after the tag and covers neither NEv nor Close; filed as lean-svm LV-18.
> 6. **After the bump:**
>    - drop the unroll lists at the 16 Core call sites (lean-svm LV-06);
>    - drop AuditChecker.lean:62-140 rows for modules no Impl imports (lean-svm LV-07: 21 of the 26 rows added in 7cfca10 have no use in program, Impl or Audit text).

### C-270: comment on aeyakovenko/percolator-lean#270 (Core ops hand-written in part)
> **Additions from the DSL-value pass** (percolator-lean 73a8384; CU from devnet A/B smoke-b524fb4, b524fb4 Core vs a989425 Core).
>
> 1. **Op 19 CU:**
>    - portfolio close +41 (C1 / C2 / C4 / C17: 1,259 vs 1,218);
>    - market close **+122** (C3.stranger-market: 792 vs 670);
>    - every close now logs `Program log: 0x0, 0x0, 0x0, 0x0, 0x0` (`event` at Core/Impl/SimpleOpsDsl.lean:195).
>
>    The log is a `sol_log_64` syscall, about 100 CU (inferred). So, without it, the portfolio close would be about 60 CU cheaper than the hand-written one, and the market close about 20 CU dearer.
>
>    The "Op 19 → `VerifiedCloseHandlerSilent` (#35)" bullet is **not drop-in**. `VerifiedCloseHandlerSilent` (lean-svm DslCloseSilent.lean:34-43, main) has no `tombstoneOff` / `tombstone` / `tombstone_ne` and no `tombstone_last` / `tombstone_final_mem`. `CloseWithTombstone` has them (DslLifecycle.lean:556-581), and Op 19's #221 / #234 promises rely on them. See the comment on lean-svm #141.
> 2. **Ops 5 / 19 → lean-svm `zeroFillWrites` (#36):** that form unrolls 122 and 122 + 58 stores. Keep the loop form until lean-svm ships it (LV-08).
> 3. **Op 0 / Op 2 genesis writes use raw offsets:**
>    - 7 zero stores in Op 0 (Core/Impl/InitOpsDsl.lean:133: `put 128 0 … put 80 0`);
>    - 37 zero stores in Op 2 (:225-239: `put 456 0 … put 96 0`), interleaved with named puts;
>    - 16 hand-split key-word stores (:135-138, :241-242).
>
>    A reader must check that 17 / 58 offsets tile 0..136 / 0..464 exactly once.
>
>    **Change:** `zeroFillWrites 0 (size / 8)` (unrolled, like today), then the named field puts and `putPubkey`. Keep the stores unrolled: Op 2 is −324..−342 CU (M1: 874 vs 1,214) and Op 0 −156 (Z1: 5,344 vs 5,500) against the hand-written loop. The whole-op deltas are measured; the share due to the stores is inferred.
> 4. **Op 2 stage-2 re-reads** (spots for the existing Op 2 bullet):
>    - Core/Impl/InitOpsDsl.lean:209-217 re-read the 9 args plus `fundingCfg`, `maxFrontBps` and `nextMarketId` that stage 1 read at :183-188;
>    - :218-219 re-check `maxFrontBps ≤ BPS_DEN`, already checked at :155.
> 5. **Verify, after Ops 0 / 2 / 13 become single declared handlers with an Audit `RefinesEv`:** these stage-run specs exist only because the bodies are split, and the Core Audit proofs consume them today:
>    - Verify/InitDexDslSpec.lean: `initDexCheck_spec` :299-429 (130), `writeWords_mem_disj` :542-572, `dex_writeWords_spec` :611-706 (96), `initDexWrite_spec` :710-800 (91);
>    - Verify/CreateMarketDslSpec.lean: `createMarketValidate_spec` :207-369 (161), `mkt_writeWords_spec` :373-451 (79), `createMarketInit_spec` :456-565 (109);
>    - Verify/ClearDeadLegDslSpec.lean: `clearClose_leg_writes` :371-404, `clearClose_writes_ctx` :406-481, `clearDeadLegClose_ctx` :484-727 (244);
>    - Verify/ClearDeadLegFwdSpec.lean: `clearDeadLegClose_fwd` :26-228 (203);
>    - Verify/PromiseCoreCranksFwd.lean: `op13_close_and_sync` :425-502.
>
>    Consumers: Core/Proofs/AdminAndOracle.lean, LedgerNVHelpers.lean and WindDown.lean; Verify/LedgerTraceInitDexAccounting.lean; Verify/PromiseCoreWaveHandlers*.lean.
>
>    Caveat, as with Ops 5 / 16 / 19: the iffs are stated under `LocalTxSetup` (Nodup metas), while the stage specs and `handle*_spec` take `AgaveTxBounds`. Only consumers that hold a `LocalTxSetup` can switch; the others keep their spec. #200 rule.

### C-279: comment on aeyakovenko/percolator-lean#279 (resolved-market sweep in 4 copies)
> **Verify proofs that exist only because Op 16's compute and `Kernels.sweepResolvedDust` are separate copies** (percolator-lean 73a8384; all added in 4289bb8):
> - Verify/AbstractSimpleSpecs.lean:
>   - `ResolveSweepBounds` :1104-1127 (24);
>   - `resolveDustSweep_stage1` :1217-1245 (29), `_stage2` :1247-1267 (21), `_stage3` :1269-1300 (32);
>   - `resolveDustSweepPure_eq_3stage` :1320-1376 (57);
>   - `resolveDustSweep_scalar_eq` :1378-1415 (38).
>   - These prove the branch-free Scalar compute (Core/Impl/SimpleOpsDsl.lean:123-146) equal to the kernel's 3 conditional stages.
> - Verify/PromiseCoreWaveHandlersSimple.lean: `resolveDustSweep_pres` :568-656 (89), `resolveDustSweep_trace` :657-819 (163).
>
> With one sweep home used by Op 16 and Op 17, the equality proofs (`_stage1..3`, `_eq_3stage`, `_scalar_eq`: 177 lines) go, and `_pres` / `_trace` are stated once over the home.
>
> The CU side of the Op 16 sweep (+202..+221 per non-sweep call) is draft PV-01.

### C-280: comment on aeyakovenko/percolator-lean#280 (leg lookup ×5; Ops 13 / 17 search twice)
> **Measured cost and 3 more spots** (devnet A/B smoke-b524fb4, b524fb4 Core vs a989425 Core; spots at percolator-lean 73a8384).
> - **CU:**
>   - Op 17 is **+94 on every path**: Q1 haircut 717 vs 623; Q2 claim 651 / 715; Q4 last winner ×4, 735..766.
>   - Op 13 is +20..+31: D2 pro-rata / snap / short +24 / +20 / +26; D5 +20; keeper +31.
> - **Op 17 re-reads after the DSL stage.** Core/TradeAndLiqOps.lean:254-255 re-read `Market.marketId` and re-run `findLegLoop`, after `claimPayoutHandler` already read the market id (Core/Impl/AdminOpsDsl.lean:149) and found the slot (:150, `findLegIdx3`).
> - **Op 13 re-reads in the DSL stage what the hand-written prefix already read.**
>   - Core/Impl/AdminOpsDsl.lean:215-216 (market id + `findLegIdx2`) and :218-220 (`side`, leg word 0, `rawBasis`) repeat Core/TradeAndLiqOps.lean:203-204 and :209-210.
>   - The side-offset selection is written twice: in `read` (:221-223) and in `fields` (:232-234).
>   - `settle_keeps_leg_meta` Verify/ClearDeadLegFwdSpec.lean:231-330 (100; also in #298) exists only to show that the re-read after settle sees the same side / rawBasis.
> - **Verify lemmas that exist only for the second search:** `findLegLoop_congr` Verify/ClaimResolvedDslSpec.lean:831-872 (42), `findLegLoop_go` Verify/ClearDeadLegDslSpec.lean:729-759 (31).
>
> **Change** (same shape as this issue's): carry `(slotIdx, side, rawB)` from the prefix into the stage with `VerifiedPostStage` (#37, lean-svm main), then delete the re-reads, the second search and the 3 lemmas.

### C-291: comment on aeyakovenko/percolator-lean#291 (Core small dups)
> **More Core spec / helper copies from the DSL ports** (percolator-lean 73a8384).
> 1. **A third dex-spec copy.** `Impl.simpleDexSpec` Core/Impl/SimpleOpsDsl.lean:71-73 (`wr : Bool`) equals `Impl.dexSpec` TradeDsl.lean:27-32 and `adminDexSpec` AdminOpsDsl.lean:98-103 when `wr = true`. Op 5 uses `wr = false`, which is `{ dexSpec with writable := false }`.
> 2. **`Impl.freshPflSpec`** SimpleOpsDsl.lean:74-76 = `Impl.freshAccountSpec PflOff.size` InitOpsDsl.lean:26-31. `PortfolioHeader.magic` is `u32 @ 0` (Layout.lean:180), so `tag := some (PortfolioHeader.magicOff, 0)` is `some (0, 0)`, with the same `errTag`.
> 3. **`Impl.isCanonicalTokenProg`** InitOpsDsl.lean:90-94 is a 4th spelling of the SPL-or-Token-2022 program check. The others are `Kernels.checkTokenProg` Kernels.lean:58-59, `PercolatorVault.checkSplTokenProg` (#283) and `checkTokenProgQuery` Core/Impl/Withdraw.lean:19-47. Make it one `Query` check via `keyEqConst` (#23, pinned) in Core/Impl/Core.lean.
> 4. **Runtime-dead `distinct` pairs** besides the Op 17 one already listed (AdminOpsDsl.lean:140):
>    - Op 16 `[(0, 1)]` SimpleOpsDsl.lean:98 comes after `unpack2`, whose strict parse rejects dups;
>    - Op 19 `distinct := [(0, 2)]` SimpleOpsDsl.lean:162 comes after `CloseAccountAccs.unpack`, which already rejects dest = acc (`resolveDup dest 1`, marker 0 → 109).
>
>    Dropping them from the NEv handlers needs a `safeDistinct` for `VerifiedHandlerNEv`. lean-svm has one only for `VerifiedHandler2` / `VerifiedHandlerN` (DslSpecN.lean:287, :324); filed as lean-svm LV-03.
>
> ELF change: new program ids at the next Core redeploy.

### C-298: comment on aeyakovenko/percolator-lean#298 (Core misc proof twins, Proofs ↔ Verify)
> **The two siblings of the `closeAccount_bounded` twin listed above** (percolator-lean 73a8384):
> - `resolveMarket_bounded` Verify/AbstractSimpleSpecs.lean:1143-1178 (36) ≅ Core/Proofs/SimpleOpsDsl.lean:132-159 (28). Same statement `resolveMarketHandler.toUpdateNEv.Bounded`; the Verify copy inlines `readFieldKey_bounded` as a local `hKey`.
> - `initPortfolio_bounded` (private) Verify/AbstractSimpleSpecs.lean:435-442 ≅ Core/Proofs/SimpleOpsDsl.lean:87-94.
>
> Neither file imports the other (checked transitively). The single home is therefore one small module next to the handlers, importing only `Percolator.Core.SimpleOps` (e.g. `Core/Proofs/SimpleOpsDslBounded.lean`), holding all 3 `*_bounded` lemmas and `readFieldKey_bounded`. Both files import it.
>
> **Not duplicates, kept on purpose:** `initPortfolio_effect` / `resolveMarket_effect` / `closeAccount_effect` (AbstractSimpleSpecs.lean:544 / :1690 / :2599). They take `AgaveTxBounds` + `ExistingFunded`, which is weaker than the Refines iffs' `LocalTxSetup` (Nodup), so they cover transactions that the iff (Core/Proofs/SimpleOpsDsl.lean:106 / :190 / :348) does not.

### C-ls141: comment on aeyakovenko/lean-svm#141 (close primitive gaps)
> **A third close gap: silent plus tombstone.** Today these are two half-handlers.
> - `CloseWithTombstone` (DslLifecycle.lean:556-581) has the tombstone fields and lemmas (`tombstone_last`, `tombstone_final_mem`), but its `event : … → Event` is mandatory, so every close logs `0x0 ×5`.
> - `VerifiedCloseHandlerSilent` (DslCloseSilent.lean:34-43, main 73db0c3, #35) is silent but has no tombstone fields or lemmas. Its `backward_ok` (:180-204) is a near-copy of `VerifiedCloseHandler.backward_ok` VerifiedCpiHandler.lean:598-627 (dupscan F49).
>
> Percolator Op 19 measured +41 (portfolio) / +122 (market) CU against its hand-written close (devnet A/B smoke-b524fb4). About 100 of that is inferred to be the log syscall.
>
> **Change:** one close handler with `event : … → DeclEvent := silent` plus the tombstone fields, and `VerifiedCloseHandlerSilent` as its `abbrev`.
>
> **Breaking:** percolator-lean uses `CloseWithTombstone` 25× in 7 files. Op 19 declares `event := fun _ _ _ _ => ⟨0, 0, 0, 0, 0⟩` (Core/Impl/SimpleOpsDsl.lean:195), and the `RefinesClose` abbrev is Core/Audit/Withdraw.lean:57. Keep the name. A field retyped to `DeclEvent` breaks that literal (it becomes `some …`, or is dropped for silent), so re-pin through percolator-lean #269.
>
> The `dest := dupOf` ask earlier in this issue applies to the same structure.
