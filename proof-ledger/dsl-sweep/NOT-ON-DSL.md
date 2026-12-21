# Not on the DSL: every Percolator op, by stage (percolator-lean a3360a7, lean-svm pin 8e28b46)

Static sweep. Sources: `git archive` of `read-bec5e1c` at `origin/main` = **a3360a76** and of `read-lean-svm` at
the pin in `lake-manifest.json` = **8e28b467** (lean-svm `origin/main` = 73db0c3 carries #32–#38 on top, **not pinned**).
Nothing was built. Owner policy: *any place not using the DSL is an issue*.

## Method

- **Inventory** (`tools/opscan.py`, data `data/ops-*.txt`): every top-level decl of the program source (no
  `Proofs/`, `Verify/`, `Audit/`, `Abi/`) is extracted with the `audit_surface.py` command splitter. For each
  op's handler (from its program's `dispatch`), the transitive closure over identifier references is classified:
  **DSL** = the decl's signature is a lean-svm DSL type (`Query`, `Writes`, `Scalar`, `Update2`, `CpiUpdate2`,
  `RecordAction`, `VerifiedHandler*`, `VerifiedCpi*`); **HAND** = a `SolanaM` def with no DSL construct; **MIX** =
  `SolanaM` glue that runs a DSL declaration (`unroll_*`, `dsl_entry`, `.run`). LOC = non-blank lines after
  stripping comments (the `audit_surface.py` rule). Shared helpers are counted once per op that reaches them.
- **Stage reading** (`tools/skel.py`): each HAND / MIX handler's call skeleton was read to place the
  hand-written spans and to name the DSL construct each span becomes.
- **Dead program code** (`tools/deadall.sh`, `data/dead.tsv`): decls in a program's source not reachable from its
  `dispatch` (0 references from the ELF closure; references from proofs are listed where they matter).
- **Core** reuses `proof-ledger/audit-surface/dsl-port.tsv` (b524fb4 / 7cfca10 / e9019d9 rows) and REVIEW-b524fb4 /
  REVIEW-4289bb8; Core program source changed only `SimpleOps.lean` (+3) since b524fb4, so the by-body
  classification stands and every file:line below is re-read at a3360a7. Companion rows are new (dsl-port rows
  for Gov / Insurance / Vault are at 6077f2b / 41b111c / 33d2566 and are superseded here for Vault: Ops 3 / 5 / 6 /
  7 / 8 moved onto `Query` in a148dd5 / 0991e38 / e37bfd9).

**Status legend.** **full** = the whole op body is a DSL declaration (parse glue / runner only);
**near** = DSL body plus a hand substitution inside it; **split** = a DSL stage plus a hand-written stage;
**header** = DSL account / ix checks, hand-written body; **hand** = no DSL.

`#4` (DslBranch: `condWrites` / `condScalar` / `Query.branch` and the 2-way `BranchHandlerN`, svm:LeanSVM/Verify/DslBranch.lean:34-363) is done for 2-way branches on writes; rows cite it only as a **gap** with the missing shape (N-way, a CPI on one arm, a branch choosing the CPI).

**Blocker legend** (lean-svm#128 item numbers; status by grep at the pin and at lean-svm main, not by the shipping
comments): `pin-unused` = shipped at 8e28b46, 0 Percolator uses (adoption only, no lean-svm change);
`main` = on lean-svm main 73db0c3 / fbb20ea, not pinned (pin bump first; not graded by us yet);
`open` = partial / open at our last grading (REVIEW-leansvm-882e2da, REVIEW-7cfca10);
`L-…` = a lean-svm primitive draft in DSL-PRIMITIVES.md (gap in an existing item, or new);
**none: portable now** = expressible with constructs at the pin, by this test: (a) every written account is a declared target within the shape's count (`VerifiedHandlerEv` 1, `VerifiedHandlerNEv k`, `CpiUpdate2` 2 + one CPI); (b) the only CPI is a `SplTransferCall` (user signer, or PDA signer with src ≠ authority); (c) no account create and no close; (d) loops are searches (`findMapList`) or fixed unrolls. Writes at a computed slot offset are allowed (precedent: Core Op 13 `clearDeadLegCloseHandler` writes the leg slot found by `findLegIdx2`, Core/Impl/AdminOpsDsl.lean:208), and so are read-only slots owned by another program (precedent: Insurance Op 4's `quote` reads the Core market, InsuranceModule.lean:982).

**Departures from prior work** (`dsl-port.tsv`, REVIEW-b524fb4): Core Op 7 is counted **split**, not full (its freshness walk `Kernels.checkAllLegsFreshLoop` runs as hand-written code through the `clock` argument), so Core full = 12 (was 13 by body); Core Op 17's tail is rated portable now (dsl-port lists #4 / #7): the sweep is the branch-free compute Op 16 already runs on the DSL and the leg free is a `condWrites` (Op 19 precedent), neither is an account create / close; Vault rows supersede the 33d2566 "0/10" row (Ops 3 / 5 / 6 / 7 / 8 moved onto `Query` in a148dd5 / 0991e38 / e37bfd9).

Pinned-but-unused #128 constructs (grep -rnw by identifier over all of Percolator at a3360a7: 0 hits for `ixOptU8` / `ixOptU64` / `ixOptPubkey`, `requirePdaEq`, `putU8` / `putU16`, `ExactAccountSpec` / `requireExactSize`, `pubkeyField` / `keyEqConst`, `decodePythV2`, `invokeBoundSigned` / `BoundCpiSpec`, `requireIxSysvar`, `unpack8`, `VerifiedTailHandler`, `optAccountWhen`, `ReachChain` / `composeLiveness`, `PreservesCpiTraceErr`, `VerifiedCreateHandler`, `SafeDistinct`, `verifiedCpiEffect_spl_iff`; the 2 `argByteAt` hits are the `Query.Decodes` field in Vault/Proofs/VaultCpiWithdraw.lean:753, the 12 `putU32` hits are a private fixture def in Vault/Proofs/VaultWitness248.lean:660 / Verify/PromiseVaultPayFwd.lean:1216, and the `unpack6` / `unpack7` hits are the older `LeanSVM.Verify.TypedAccounts` wrappers, not `DslSpecN`):
#17 `DslLiveness`, #18 `DslCpiTraceErr`, #19 `DslPdaAndDelta.requirePdaEq`, #20 / #21 `DslSubWordAndSize`,
#22 / #24 `DslSplForward*`, #23 `DslPubkeyQuery`, #25 `DslFeeds`, #26 `DslCpiBind`, #27 `DslIxSysvar`,
#28 `DslIxOpt`, #29 `DslSpecN`, #30 `DslPlanRefine`, plus `DslLifecycle.VerifiedCreateHandler` (#7).

## Summary

| program | ops | full | near | split | header | hand | non-blank LOC reachable from `dispatch`: HAND / MIX / DSL (`opscan.py`; helpers in other program files included) |
|---|---|---|---|---|---|---|---|
| Core | 21 | 12 (4, 5, 6, 8, 9, 14, 16, 19, 21, 22, 24, 25) | 1 (2) | 4 (0, 7, 13, 17) | 4 (10, 11, 12, 23) | 0 | 1,356 / 158 / 895, plus 493 dead (§ Core dead code) |
| Vault | 10 | 1 (6) | 0 | 4 (3, 5, 7, 8) | 0 | 5 (0, 1, 2, 4, 9) | 1,215 / 0 / 289 (incl. OracleAdapter feed / u128 and OracleAmm helpers) |
| Insurance | 6 | 2 (3, 5) | 1 (4) | 1 (2) | 0 | 2 (0, 1) | 400 / 0 / 208 |
| Reward | 5 | 0 | 0 | 0 | 0 | 5 | 607 / 0 / 0 |
| Governance | 11 | 2 (5, 10) | 0 | 0 | 0 | 9 | 379 / 4 / 83 |
| Incentives | 9 | 0 | 0 | 0 | 0 | 9 | 659 / 0 / 0 (incl. Governance helpers) |
| Oracles (Adapter 2 + EWMA 3) | 5 | 0 | 0 | 0 | 0 | 5 | Adapter 431, EWMA 486 (feed / u128 helpers counted in both) / 0 / 0 |
| Matchers (base 3, Limit 6, OracleAmm 4) | 13 | 0 | 0 | 0 | 0 | 13 | base 171, Limit 379, OracleAmm 757 / 0 / 0 |
| **total** | **80** | **17** | **2** | **9** | **4** | **48** | |

`EvilMatcher.lean` (94 L) is a test fixture, not a deployed program; excluded.

---

## Core (21 ops)

| op | name | status | hand-written spans (file:line, non-blank LOC) | target DSL construct (keep / delete) | blocker |
|---|---|---|---|---|---|
| 0 | InitDex | split | Core/SimpleOps.lean:26-39 (14): u8 args via `loadU8 ix.ptr 1..3`, `Token2022.requireCollateralMint`, `systemTransfer` / `systemAllocateSigned` / `systemAssignSigned` / `tokenInitializeAccount3` | keep `initDexCheckHandler` (Core/Impl/InitOpsDsl.lean:98) as the prefix; the vault account becomes a `VerifiedCreateHandler` (DslLifecycle:182) whose `createCpi` is the declared System create (L-CREATE) + InitializeAccount3; `initDexWriteHandler` (:117) becomes a `VerifiedPostStage` (#37) carrying the check outputs; args → `Query.argByteAt` / `ixOptU8` (#28) | L-CREATE (#7 gap), #37 main, #28 pin-unused, L-TOKACCT (mint guard as a spec) |
| 2 | CreateMarket | near | Core/SimpleOps.lean:55-58 (3): `copy_rewardRecipient` / `copy_insuranceAuth` / `copy_bufferAuth` at ix ≥ 113 / 155 / 187; stage 2 re-reads 9 args | read the 3 keys in `createMarketInitHandler` (Core/Impl/InitOpsDsl.lean:204) with `ixOptPubkey 81 / 123 / 155 0` (#28) and write them with `putPubkey`; merge the validate + init stages into one `VerifiedHandlerNEv 2`; delete `optArgU64` / `optArgPubkeyOr` (InitOpsDsl.lean:40-85, 43 L) for the #28 names | none: portable now (#28 pin-unused) |
| 4 | UpdateOracle | full | — | — | (#20 exact size flips IAD → 100, behaviour only) |
| 5 | InitPortfolio | full | — | delete local `zeroWrites` / `zeroWords_bind_eq` / `putPubkey` (Core/Impl/SimpleOpsDsl.lean:14-54) for lean-svm `zeroFillWrites` / `putPubkey` | #36 main |
| 6, 8, 24 | Deposit{Collateral,Insurance,Buffer} | full | runner `runVault7` Core/VaultOps.lean:35-41 (parse glue) | iff promise via `verifiedCpiEffect_spl_iff` (#22) | #22 / #24 pin-unused |
| 7 | WithdrawCollateral | split | pre-stage `Impl.withdrawClock` Core/Impl/Withdraw.lean:76-85 (10) → `Kernels.checkAllLegsFreshLoop` Core/Kernels.lean:387-416 (30) passed as the `clock` argument; compute twin `withdrawComputeRun` Withdraw.lean:98-105 (8); `checkTokenProgQuery` Withdraw.lean:19-47 (29, #14 workaround with an in-Impl proof) | freshness walk → a `DslLoop` over the trailing market accounts (L-LEGLOOP) declared as a pre-stage (#37); compute → the `Scalar` decl only (#16); `checkTokenProgQuery` → `DslPubkeyQuery.keyEqConst` ∨ (#23); self-authority PDA payout → #34 | L-LEGLOOP (#1 / #11 / #15 open), #16 open (L-ONCE), #23 pin-unused, #34 main |
| 9, 21, 25 | Withdraw{Insurance,Buffer} / ClaimReward | full | runners `runVault7` / `runReward7` Core/VaultOps.lean:35-49 (#13 residual) | one runner with a slot map (DUP-12); iff via #34 (self-authority vault) + #24 `SafeDistinct` | #34 main, #24 pin-unused |
| 10 | RefreshLeg | header | Core/Impl/TradeDsl.lean:145-153 (settle arm: `Kernels.settleAndRefreshLeg` Core/Kernels.lean:794-823 (27) + its callees `syncLegMargins` :560-605 (45) … ; `freeLegIfEmpty` :450-459 (10)); optional-flag parse :140-144 | `refreshHeaderQuery` (:70) stays; the settle arm becomes a `VerifiedTailHandler` (#30) whose plan is the per-leg settle `Scalar`; long-term the leg settle is a L-LEGLOOP body with `DslBranch` (bankrupt vs solvent, #4); flag → `ixOptU8` (#28) | #30 pin-unused, L-LEGLOOP (#1 open), #6 |
| 11 | Trade | header | Core/Impl/TradeDsl.lean:199-231 (ctx marshalling) + `Kernels.tradeCore` Core/Kernels.lean:965-1149 (142) / `tradeNettedCore` :1177-1218 (42) and their kernels | `tradeHeaderQuery` (:179) stays; body → `VerifiedTailHandler` (#30) with a pure trade plan, then `VerifiedHandlerNEv 4` (dex, mkt, pflL, pflS) with `dupOf` roles (#10) and the trailing market cursor (#11) | #30 pin-unused, #1 / #2 / #10 / #11 open |
| 12 | Liquidate | header | Core/Impl/LiquidateDsl.lean:306-455 (150, whole body after the header); header split into ≤ 5-arg frames `checkLiqStateDsl` / `checkLiqCustodyDsl` :271-279 | header → one `unpack7` + one `Query` (#29); body → `VerifiedTailHandler` (#30) over the existing (dead) plan `computeLiqPlan` / `computeMode0Market` (:92-189); fee CPI `runLiqFeeCpi` (:281) → `SplTransferCall` with the self-authority iff (#34); mode-0 3-way branch → `DslBranch` (#4) | #29 / #30 pin-unused, #34 main, #1 open, #4 gap: 3-way mode-0 arm (`BranchHandlerN` is 2-way) |
| 13 | ClearDeadLeg | split | Core/TradeAndLiqOps.lean:191-221 (prefix checks, `findLegLoop`, `settleAndRefreshLeg`, freshness loop; 29 non-blank) + :235-236 (`syncLegMargins`, `freeLegIfEmpty`) | close stage `clearDeadLegCloseHandler` (Core/Impl/AdminOpsDsl.lean:208) becomes a `VerifiedPostStage` (#37) after the settle prefix; the prefix checks → `Query`; settle → L-LEGLOOP body; pass `slotIdx` out instead of searching twice (DUP-03) | #37 main, L-LEGLOOP (#1 open) |
| 14, 16, 19, 22 | StartWindDown / ResolveMarket / CloseAccount / SetPortfolioMatcher | full | — | Op 19: `CloseWithTombstone` → `VerifiedCloseHandlerSilent` (drops the forced `log64(0,…)`); Ops 14 / 16 status byte → `putU8` (#21) | #35 main, #21 pin-unused |
| 17 | ClaimResolved | split | Core/TradeAndLiqOps.lean:254-257 (`findLegLoop` again, `freeLegIfEmpty`, `Kernels.sweepResolvedDust` Core/Kernels.lean:120-159 (40)) | fold the last-winner sweep and the leg free into `claimPayoutHandler.compute` / `fields` (it already reads dex + mkt + pfl, `VerifiedHandlerNEv 3`) using the Op 16 sweep (DUP-02) and `condWrites`; or #37 post-stage | none: portable now (or #37 main) |
| 23 | TradeWithMatcher | header | entry `tradeWithMatcherEntry` Core/Impl/TradeMatcherDsl.lean:349-368 (20) hand-unrolled; body `tradeWithMatcherBody` :263-332 (70) + `prepOffersLoopDsl` :167-220 (54) + `settleOffersLoopDsl` :224-259 (36) + `checkDistinctMarketIdDsl` :141-155 (15) + `invokeMatcher{1,3}Dsl` :125-138 (11) + validators :110-122 (11) | entry → `dsl_entry` with `dupOf` (#10 / #13); matcher call → `MatcherAssumption` CPI-then-read (#12) with `requirePostCpiAccount` (#33); offers loops → L-LEGLOOP; distinct ids → L-IDTABLE | #12 open, #33 main, #10 / #11 / #13 open, L-LEGLOOP, L-IDTABLE |

**Core dead code** (unreachable from `Core.dispatch`, `data/dead.tsv`): old Op 10 / 11 / 23 text
Core/TradeAndLiqOps.lean:77-179, 265-538 (310 L, DUP-01); dead Op 12 plan Core/Impl/LiquidateDsl.lean:44-235
(127 L of `Scalar` / `Writes` decls: `effQtyCeilScalar` … `feePflWrites`) — these are exactly the specs #30 would
tie to the body, so they are kept by the Op 12 row, not deleted; Kernels: `checkSysProg` :62-63, `checkDexVaultAndMint`
:65-74, `checkFundingCfg` :84-87, `sideCloseCap` :252-256, `computeMarginWithFloor` :277-280,
`checkAllLegsFlatLoop` :461-481, `legEffectiveQty` :549-553 (51 L); `tradeWithMatcherSpec`
Core/Impl/TradeMatcherDsl.lean:336-340 (5).

### Draft N-CORE

- **Repo:** aeyakovenko/percolator-lean · **Labels:** `not-on-dsl`, `depends: lean-svm`
- **Title:** `[not-on-dsl] Core: 9/21 ops hand-written in part (Ops 0 / 7 / 13 / 17 split, Ops 10 / 11 / 12 / 23 header-only, Op 2 near)`
- **Body:**

  Core is 12/21 ops fully on the DSL at a3360a7. The other 9 have hand-written stages (file:line at a3360a7; LOC non-blank):

  - [ ] **Op 2 CreateMarket** (near): Core/SimpleOps.lean:55-58 copies 3 keys by hand. → read them with `ixOptPubkey 81/123/155 0` (lean-svm#128 #28, pinned) inside `createMarketInitHandler` and write with `putPubkey`; merge the two stages into one `VerifiedHandlerNEv 2`; delete `Impl.optArgU64` / `optArgPubkeyOr` (Core/Impl/InitOpsDsl.lean:40-85). *Portable now.*
  - [ ] **Op 17 ClaimResolved** (split): Core/TradeAndLiqOps.lean:254-257 (`findLegLoop`, `freeLegIfEmpty`, `Kernels.sweepResolvedDust` Kernels.lean:120-159). → fold the sweep (Op 16's compute, DUP-02) and the leg free into `claimPayoutHandler`; delete the hand tail and `sweepResolvedDust`. *Portable now.*
  - [ ] **Op 0 InitDex** (split): Core/SimpleOps.lean:26-39 (mint guard + 4 System / Token CPIs). → `VerifiedCreateHandler` for the vault account (L-CREATE) + `VerifiedPostStage` for the 17-word genesis (#37); u8 args via `argByteAt` (#28).
  - [ ] **Op 13 ClearDeadLeg** (split): Core/TradeAndLiqOps.lean:191-221, 235-236 (prefix, settle, freshness loop, sync, free). → `clearDeadLegCloseHandler` as a `VerifiedPostStage` (#37) after a declared prefix; settle → L-LEGLOOP; search the leg once (DUP-03).
  - [ ] **Op 7 WithdrawCollateral** (split): `withdrawClock` Core/Impl/Withdraw.lean:76-85 + `Kernels.checkAllLegsFreshLoop` Kernels.lean:387-416 run as the clock hook; compute twin Withdraw.lean:98-105; `checkTokenProgQuery` Withdraw.lean:19-47. → declared pre-stage loop (L-LEGLOOP + #37), compute once (#16), `keyEqConst` (#23).
  - [ ] **Op 10 RefreshLeg** (header): Core/Impl/TradeDsl.lean:140-153 + `Kernels.settleAndRefreshLeg` Kernels.lean:794-823 (+ callees). → `VerifiedTailHandler` (#30) over a per-leg settle plan; then L-LEGLOOP + #4.
  - [ ] **Op 11 Trade** (header): Core/Impl/TradeDsl.lean:199-231 + `Kernels.tradeCore` Kernels.lean:965-1149 / `tradeNettedCore` :1177-1218. → `VerifiedTailHandler` (#30) then `VerifiedHandlerNEv 4` with `dupOf` (#10) + trail (#11).
  - [ ] **Op 12 Liquidate** (header): Core/Impl/LiquidateDsl.lean:306-455 (150 L). → `unpack7` + one header `Query` (#29), `VerifiedTailHandler` (#30) over the existing `computeLiqPlan` / `computeMode0Market` (:92-189, dead today), fee CPI via the self-authority `SplTransferCall` iff (#34).
  - [ ] **Op 23 TradeWithMatcher** (header): Core/Impl/TradeMatcherDsl.lean:141-368 (entry, body, offers loops, invokes). → `dsl_entry` + `dupOf` (#10 / #13), CPI-then-read (#12) with `requirePostCpiAccount` (#33), loops via L-LEGLOOP / L-IDTABLE.
  - [ ] **Full ops, adoption only:** Op 19 → `VerifiedCloseHandlerSilent` (#35); Ops 5 / 19 local `zeroWrites` / `zeroWords_bind_eq` / `putPubkey` / `condQuery` (Core/Impl/SimpleOpsDsl.lean:14-70) → lean-svm `zeroFillWrites` / `putPubkey` / `condQuery` (#36); Ops 14 / 16 status RMW → `putU8` (#21); Ops 6 / 8 / 24 iff via #22; Ops 9 / 21 / 25 iff via #34 + #24.
  - [ ] **Dead code:** delete Kernels `checkSysProg` / `checkDexVaultAndMint` / `checkFundingCfg` / `sideCloseCap` / `computeMarginWithFloor` / `checkAllLegsFlatLoop` / `legEffectiveQty` (51 L) and `tradeWithMatcherSpec` after repointing their proofs; old Op 10 / 11 / 23 text is DUP-01.

  **Depends on (lean-svm):** aeyakovenko/lean-svm#128 items #1, #10, #11, #12, #16 (open), #13 residual (dup / trail entry for Op 23), #4 gap (Op 12's 3-way arm); #33, #34, #35, #36, #37 (on main, need the pin bump N-PIN); and the primitive drafts L-LEGLOOP, L-CREATE, L-IDTABLE, L-TOKACCT. Items #21 / #22 / #23 / #24 / #28 / #29 / #30 are pinned and unused (adoption only).

---

## Vault (PercolatorVault, 10 ops)

| op | name | status | hand-written spans (file:line, LOC) | target DSL construct | blocker |
|---|---|---|---|---|---|
| 0 | InitVault | hand | PercolatorVault.lean:1104-1164 (50) + `copyPvMarketsLoop` :455-469 (15) + `cpiInitPvPortfolio` :964-981 (18) + `writePvPdaSeeds` :599-609 | `VerifiedCpiHandler`: fresh exact-size vault spec (#20) + `Writes`; allowed-market copy (L-IDTABLE); PDA-signed CPI to Core Op 5 as a `BoundCpiSpec` (L-BOUNDCPI) with a `PdaSpec` signer (L-PDA); `parseStrict8` → `unpack8` (#29) | L-BOUNDCPI, L-IDTABLE, L-PDA; #20 / #29 pin-unused |
| 1 | SetVaultMatcher | hand | :1174-1240 (55) + `checkPvMarketAllowedLoop` :471-485, `checkSubsetMarketsLoop` :487-500, `checkAmmNoCustomFeedLoop` :580-597, inline CPI metas :1224-1240 | `Query` read with table subset / no-custom-feed checks (L-IDTABLE) + 0-write `CpiUpdate2` whose `after` is a `BoundCpiSpec` to Core Op 22 | L-IDTABLE, L-BOUNDCPI |
| 2 | DepositVault | hand | :1250-1341 (76) + NAV path `loadFreshPvNav` :753-767 → `verifyLegMarketEntryKLoop` :660-711 (52), `scanPvPflPosPnlLoop` :718-748 (31), `parseOracleFeed` OracleAdapter.lean:407-515 (98); spot alignment `pvDepositPairsLoop` :835-851 / `pvDepositPairAligned` :798-832; `pvApplyDepositReceipt` :911-925; `cpiVaultTransfer7` :1004-1045 (42) | pre-stage NAV = L-LEGLOOP over open legs + L-FEEDS decode, declared before a `CpiUpdate2` (#37 / #15); receipt fresh-vs-existing → `DslBranch` (#4); CPI → `BoundCpiSpec` (Core Op 6) | L-LEGLOOP, L-FEEDS, L-BOUNDCPI, #37 main |
| 3 | WithdrawVault | split | DSL: `withdrawAction` (`CpiUpdate2`) :1585-1593 with `withdrawQuery` :1488-1531. Hand: pre-stage `withdrawClock` :1595-1611 (17, NAV + spot alignment as above); compute twin `withdrawComputeRun` :1456-1474 (19); `withdrawAfter` :1558-1583 (26: `pvCloseReceipt` :1549-1556, `cpiVaultTransfer7`, `pvRequireExitGate` :1346-1349) | pre-stage → L-LEGLOOP + #37; compute once (#16); `after` → `BoundCpiSpec` (L-BOUNDCPI) + receipt close as a declared step (L-CLOSE) + exit gate as a post-CPI read (#12 / #33) | L-LEGLOOP, #16, L-BOUNDCPI, L-CLOSE, #12 open / #33 main |
| 4 | VaultTakeoverLiquidate | hand | :1673-1777 (89) + `pvTakeoverSpotGap` :521-551 (30), `pvCheckTakeoverFee` :561-567 (before/after fee balance), `cpiTakeoverLiquidateSigned` :1047-1092 (46), `cpiVaultTransfer7` | two `BoundCpiSpec` calls (Core Op 12 mode 1, then Op 6) with a before/after balance read (L-BALDELTA, #12); spot gap via L-FEEDS; allowed market via L-IDTABLE; trailing markets (#11) | L-BOUNDCPI, L-BALDELTA (#12), L-FEEDS, L-IDTABLE, #11 |
| 5 | RequestWithdrawVault | split | DSL `requestAction` (`Update2`) :1875-1888; hand pre-stage `requestClock` :1890-1899 (10, NAV) and compute twin `requestComputeRun` :1813-1820 | pre-stage via L-LEGLOOP + #37; compute once (#16) | L-LEGLOOP, #37 main, #16 |
| 6 | CancelWithdrawVault | full | parse glue :1992-1998 | — | — |
| 7, 8 | Request / CancelVaultAmmExit | split | DSL header `ammExitBaseQuery` :2023-2037 + `requestAmmExitQuery` / `cancelAmmExitQuery` :2040-2059; hand runner `runVaultAmmExit` :2061-2082 (22: 5 × `nextCursor` + 5 × `requireNonDup`) and CPI `cpiVaultAmmExit` :2000-2017 (18) | one 0-write `CpiUpdate2` per op with `after := BoundCpiSpec.toAfter` (PDA-signed, target = `vault.allowedMatcherProg`), entered via `dsl_entry` / `unpack5` | L-BOUNDCPI (stored-key target) |
| 9 | SettleMaturedWithdrawVault | hand | :2122-2226 (91) + the NAV path + `pvExitCapLimit` :898-906, `pvCommitExitQueue` :932-944, `pvApplyWithdrawReceipt` :949-962, `cpiVaultTransfer7` | same shape as Op 3: `CpiUpdate2` (vault + receipt) with the NAV pre-stage and a `BoundCpiSpec` payout | as Op 3 |

Dead: `pvComputeMarginWithFloor` :650-653, `pvQueuedPayout` :928-929.

### Draft N-VAULT

- **Repo:** aeyakovenko/percolator-lean · **Labels:** `not-on-dsl`, `depends: lean-svm`
- **Title:** `[not-on-dsl] Vault: 9/10 ops hand-written in whole or part (Ops 0 / 1 / 2 / 4 / 9 hand, Ops 3 / 5 / 7 / 8 split)`
- **Body:**
  - [ ] **Ops 7 / 8** (split): runner PercolatorVault.lean:2061-2082 + CPI :2000-2017. → one `CpiUpdate2` each with `after := BoundCpiSpec.toAfter` (L-BOUNDCPI); delete `runVaultAmmExit` / `cpiVaultAmmExit`.
  - [ ] **Ops 3 / 9** (split / hand): pre-stage `withdrawClock` :1595-1611 and Op 9's inline NAV; `withdrawComputeRun` :1456-1474; `withdrawAfter` :1558-1583. → NAV as a declared loop (L-LEGLOOP) before the `CpiUpdate2` (#37); compute once (#16); payout via `BoundCpiSpec`; receipt close via L-CLOSE; exit gate as a post-CPI read (#33). Op 9 reuses Op 3's declaration with the permissionless signer spec.
  - [ ] **Op 5** (split): `requestClock` :1890-1899 and `requestComputeRun` :1813-1820. → same pre-stage; compute once.
  - [ ] **Op 2** (hand): :1250-1341. → NAV pre-stage + `DslBranch` receipt + `BoundCpiSpec` to Core Op 6.
  - [ ] **Op 0 / Op 1** (hand): :1104-1164, :1174-1240. → `Writes` + table ops (L-IDTABLE) + `BoundCpiSpec` (Core Op 5 / Op 22).
  - [ ] **Op 4** (hand): :1673-1777. → two `BoundCpiSpec` calls + before/after fee read (L-BALDELTA).
  - [ ] Delete dead `pvComputeMarginWithFloor` :650-653 and `pvQueuedPayout` :928-929.

  **Depends on (lean-svm):** aeyakovenko/lean-svm#128 items #1 / #11 / #12 / #15 / #16 (open), #33 / #37 (main, pin bump N-PIN); primitive drafts L-BOUNDCPI, L-LEGLOOP, L-FEEDS, L-IDTABLE, L-PDA, L-CLOSE, L-BALDELTA.

---

## Insurance (InsuranceModule, 6 ops)

| op | name | status | hand-written spans | target DSL construct | blocker |
|---|---|---|---|---|---|
| 0 | InitPool | hand | InsuranceModule.lean:417-482 (53) + seed writers :249-288 (32) + `systemAllocateInsPoolSigned` / `systemAssignInsPoolSigned` :292-332 (38) | `VerifiedCreateHandler` (DslLifecycle:182) with `createCpi` = declared PDA-signed allocate + assign (L-CREATE) and a 4- or 5-seed `PdaSpec` (the 5th seed only when delay ≠ 0, L-PDA); 18 / 26 / 27-byte ix → `ixOptU64` (#28) | L-CREATE, L-PDA, #28 pin-unused |
| 1 | Deposit | hand | `handleDepositK` :518-623 (89) + `peekPoolKind` :505-509, `depositNav` :487-495, `cpiDepositInsurance` :336-367 (32) | `CpiUpdate2` (pool, receipt) + `BoundCpiSpec` to Core Op 8 (owner-forwarded signer); fresh vs existing receipt and first-deposit dead shares → `DslBranch` (#4); optional `minShares` → `ixOptU64` (#28) | L-BOUNDCPI, #28 pin-unused |
| 2 | Withdraw | split | DSL `withdrawAction` :845-853 / `withdrawQuery` :766-816. Hand: parse `handleWithdrawK` :862-895 (34); compute twin :716-737 + `withdrawCompute_run_eq` :739-757; CPI `cpiWithdrawInsurance` :372-407 (36) + seeds :249-288 inside `withdrawAfter` :828-843 | `after := BoundCpiSpec.toAfter` (Core Op 9, pool PDA signer from a `PdaSpec`); compute once (#16); parse → `dsl_entry` | L-BOUNDCPI, L-PDA, #16 |
| 3 | CloseReceipt | full | — | — | — |
| 4 | RequestWithdraw | near | `Query.specialize` substitutes hand code: `navQuote` :942-948 → `requestNav` :951-956; the pool check → `checkInsPool` :232-235 | delete the `specialize` substitutions once the declared `Query` compiles as is | #16 open (L-ONCE) |
| 5 | CancelWithdraw | full | — | — | — |

### Draft N-INS

- **Repo:** aeyakovenko/percolator-lean · **Labels:** `not-on-dsl`, `depends: lean-svm`
- **Title:** `[not-on-dsl] Insurance: 4/6 ops hand-written in whole or part (Ops 0 / 1 hand, Op 2 split, Op 4 near)`
- **Body:**
  - [ ] **Op 4** (near): `Query.specialize` → `requestNav` (InsuranceModule.lean:951-956) and `checkInsPool` (:232-235). → compile `navQuote` / the pool check directly; delete both substitutions.
  - [ ] **Op 2** (split): `cpiWithdrawInsurance` :372-407 inside `withdrawAfter` :828-843; compute twin :716-757. → `BoundCpiSpec` payout to Core Op 9 signed by the pool `PdaSpec`; compute once.
  - [ ] **Op 1** (hand): `handleDepositK` :518-623 + `cpiDepositInsurance` :336-367. → `CpiUpdate2` + `BoundCpiSpec` + `DslBranch` (fresh receipt / first deposit).
  - [ ] **Op 0** (hand): :417-482 + :249-332. → `VerifiedCreateHandler` with a declared PDA create (L-CREATE, L-PDA).
  - [ ] Seed writers `writeInsPoolPdaSeeds{,5,D}` (:249-288) → one `PdaSpec` (DUP-07).

  **Depends on (lean-svm):** aeyakovenko/lean-svm#128 #16 (open), #28 (pinned, unused); primitive drafts L-BOUNDCPI, L-PDA, L-CREATE, L-ONCE.

---

## Reward (RewardModule, 5 ops, all hand)

| op | name | status | hand-written spans | target DSL construct | blocker |
|---|---|---|---|---|---|
| 0 | InitReward | hand | RewardModule.lean:647-781 (112) + `checkToken2022MintTlv` :448-461, `rejectMintExt` :437-439, `isNativeMint` :488-496, `checkInitializedTokAcc` :499-520 (20), `verifyRewAuthPda` :525-544 (20) | `VerifiedHandlerEv` writing the cfg (fresh exact-size spec, #20); token accounts / mints as `AccountSpec`s (L-TOKACCT); `rewAuthPda` via `requirePdaEq` (single seed: #19 pinned works) | L-TOKACCT; #19 / #20 pin-unused |
| 1 | StartEpoch | hand | :882-917 (34) + `startEpochPullAndTail` :827-866 (37) + `startEpochTail` :783-825 (32) + `cpiClaimReward` :568-601 (34) | `CpiUpdate2` (cfg, epochAcc) + `BoundCpiSpec` to Core Op 21 under the reward PDA; the epoch writes use the measured `pulled = postQ − preQ` around the CPI (RewardModule.lean:853-865), i.e. a before/after read (L-BALDELTA); live-market branch → `condWrites` | L-BOUNDCPI, L-BALDELTA (#12); #4 gap: CPI only on one arm (`if availMkt > 0`, RewardModule.lean:852), `CpiUpdate2` always calls |
| 2 | SubmitBid | hand | :931-1006 (65): bidder-signed `tokenTransferChecked` :993 with pre / post escrow balance :991-995; fresh vs existing receipt :975-985 | `CpiUpdate2` + `SplTransferCall` (user signer, #22 forward iff) + before/after delta read (L-BALDELTA) + `DslBranch` receipt | L-BALDELTA (#12); #22 pin-unused |
| 3 | SettleEpoch | hand | :1021-1093 (62) + `tokenBurnSigned` :547-565 (19), `nextReserveRateU64` :609-625 | `CpiUpdate2` (epochAcc, cfg) with `after` = PDA-signed Burn (L-MINTBURN) or PDA-signed `SplTransferCall` to the burn sink (#22), chosen by `DslBranch` on `burnMode` | L-MINTBURN; #4 gap: the branch selects between two different CPIs (Burn vs TransferChecked, RewardModule.lean:1063-1072) |
| 4 | ClaimQuote | hand | :1109-1200 (80): closes `bidReceipt` (zero, `MAGIC_CLOSED`, lamports to bidder :1165-1173), writes epochAcc and cfg (3 accounts), dust branches :1177-1193, PDA-signed `tokenTransferCheckedSigned` :1197 (src quoteVault ≠ authority) | `CpiUpdate2` (epochAcc, cfg) + receipt close as a declared step (L-CLOSE) + `SplTransferCall .pda` (#22 forward iff) + `DslBranch` | L-CLOSE (close-as-step); #2 / #3 (3 written accounts + CPI) |

Shared hand helpers: `requireNonDup` :403-404, `writeRewPdaSeeds` :406-416, `getSlot` :418-422, `checkRewardCfg` :424-427, `checkEpochAcc` :429-433, `satAdd64` :464 (DUP-06 / DUP-07).

### Draft N-REWARD

- **Repo:** aeyakovenko/percolator-lean · **Labels:** `not-on-dsl`, `depends: lean-svm`
- **Title:** `[not-on-dsl] Reward: 5/5 ops hand-written (Init, StartEpoch, SubmitBid, SettleEpoch, ClaimQuote)`
- **Body:**
  - [ ] **Op 4 ClaimQuote** RewardModule.lean:1109-1200 → `CpiUpdate2` (epochAcc, cfg) + receipt close as a step (L-CLOSE) + `SplTransferCall .pda` (forward iff #22).
  - [ ] **Op 0 InitReward** :647-781 → `VerifiedHandlerEv` + token / mint specs (L-TOKACCT) + `requirePdaEq` (#19, single seed) replacing `verifyRewAuthPda` :525-544.
  - [ ] **Op 2 SubmitBid** :931-1006 → `SplTransferCall` (user signer) + before/after delta (L-BALDELTA).
  - [ ] **Op 3 SettleEpoch** :1021-1093 → PDA-signed Burn (L-MINTBURN) / transfer, delete `tokenBurnSigned` :547-565.
  - [ ] **Op 1 StartEpoch** :782-917 → `CpiUpdate2` + `BoundCpiSpec` to Core Op 21; delete `cpiClaimReward` :568-601.
  - [ ] Shared helpers → lean-svm names (DUP-06), seeds → `PdaSpec` (DUP-07).

  **Depends on (lean-svm):** aeyakovenko/lean-svm#128 #2 / #3 / #12 (open), #4 gap (conditional CPI, CPI chosen by a branch); #19 / #20 / #22 (pinned, unused); primitive drafts L-TOKACCT, L-BALDELTA, L-MINTBURN, L-BOUNDCPI, L-CLOSE.

---

## Governance (GovernanceModule, 11 ops)

| op | name | status | hand-written spans | target DSL construct | blocker |
|---|---|---|---|---|---|
| 0 | InitGovRealm | hand | GovernanceModule.lean:159-183 (25) + `derivePda` :87-100, `checkSplMint` :128-133, `checkSplAccount` :148-153 | `VerifiedHandlerEv` (realm writes) + mint / vault specs (L-TOKACCT) + `PdaSpec` for the escrow authority | L-TOKACCT, L-PDA (`[tag, realm]` + `tryFindProgramAddress` bump) |
| 1 | LockVoteCoins | hand | `lockPrefix` :187-229 (43) + :233-235 | `CpiUpdate2` (escrow) + `SplTransferCall` (voter signer, #22); fresh vs existing escrow (escrow signer only when fresh) → `DslBranch` | none: portable now (fresh-escrow signer as `Query.branch` + `Query.signer`, as Insurance `quote` does at InsuranceModule.lean:960-961; #22 pin-unused) |
| 2 | UnlockVoteCoins | hand | `unlockPrefix` :241-280 (40) + :285-287 (PDA-signed transfer, src = vault ≠ escAuth) | `CpiUpdate2` + `SplTransferCall .pda` (#22 forward iff) | none: portable now |
| 3 | CreateProposal | hand | :291-328 (38) | `VerifiedHandlerNEv 2` (realm nextProposalId, proposal init) | none: portable now (#21 for the u8 fields) |
| 4 | CastVote | hand | :332-373 (42) + `checkPdaKey voteRec [prop, voter]` :359 | `VerifiedHandlerNEv 3` (prop, escrow, voteRec) + 2-seed `PdaSpec` + `condWrites` (fresh / existing record) | L-PDA |
| 5 | FinalizeProposal | full | — | status byte RMW → `putU8` (#21) | #21 pin-unused |
| 6 | AllocVoteRecord | hand | `allocVotePrefix` :465-476 + `allocPrefix` :110-115 + `allocTail` :119-124 | `VerifiedCreateHandler` + L-CREATE + 2-seed `PdaSpec` | L-CREATE, L-PDA |
| 7 | CloseVoteEscrow | hand | :382-401 (20) + `resolveDrainDest` :64-71 + `drainClosedAccount` :74-82 | silent close with a dest that may alias the owner (L-CLOSE) | L-CLOSE (#10 / #35) |
| 8 | CloseVoteRecord | hand | :405-440 (36) | L-CLOSE + `PdaSpec` + `DslBranch` (live / closed / recycled proposal) | L-CLOSE, L-PDA |
| 9 | CloseProposal | hand | :443-462 (20) | `VerifiedCloseHandlerSilent` (dest any writable ≠ prop) | #35 main |
| 10 | VetoProposal | full | — | `putU8` (#21) | #21 pin-unused |

`checkRec` :51-55 / `checkSized` :58-62 (exact size + magic, used by every hand op) → `ExactAccountSpec` (#20, pinned).

### Draft N-GOV

- **Repo:** aeyakovenko/percolator-lean · **Labels:** `not-on-dsl`, `depends: lean-svm`
- **Title:** `[not-on-dsl] Governance: 9/11 ops hand-written (Ops 0-4, 6-9)`
- **Body:**
  - [ ] **Op 2 Unlock** GovernanceModule.lean:241-287 → `CpiUpdate2` + `SplTransferCall .pda` (#22). *Portable now.*
  - [ ] **Op 3 CreateProposal** :291-328 → `VerifiedHandlerNEv 2`. *Portable now.*
  - [ ] **Op 1 Lock** :187-235 → `SplTransferCall` (voter) + `Query.branch` / `condWrites` for the fresh escrow. *Portable now.*
  - [ ] **Op 4 CastVote** :332-373, **Op 6 AllocVoteRecord** :465-482 → 2-seed `PdaSpec` (L-PDA), declared create (L-CREATE).
  - [ ] **Ops 7 / 8 / 9 closes** :382-462 → L-CLOSE / `VerifiedCloseHandlerSilent`; delete `drainClosedAccount` / `resolveDrainDest` (:64-82).
  - [ ] **Op 0 InitGovRealm** :159-183 → `VerifiedHandlerEv` + L-TOKACCT + L-PDA.
  - [ ] `checkRec` / `checkSized` :51-62 → `ExactAccountSpec` (#20); Ops 5 / 10 flag RMW → `putU8` (#21).

  **Depends on (lean-svm):** aeyakovenko/lean-svm#128 #35 (main, N-PIN), #20 / #21 / #22 (pinned, unused); L-PDA, L-CREATE, L-CLOSE, L-TOKACCT.

---

## Incentives (IncentivesModule, 9 ops, all hand)

| op | name | status | hand-written spans | target DSL construct | blocker |
|---|---|---|---|---|---|
| 0 | InitWithGenesisTargets | hand | IncentivesModule.lean:380-397 (18) → `handleInitIncentives` :243-288 (46; mint-authority PDA via `derivePda TAG_INC_MINT`, Gov `checkSplMint`) + `initGenesisTarget` :292-321 (30) ×≤ 15 via `initGenesisStep` / `initGenesisBound15` :336-369 | cfg `VerifiedHandlerEv` + mint spec (L-TOKACCT) + `PdaSpec`; the genesis targets = a declared loop over trailing accounts writing k records (#11 + L-LEGLOOP-style `forEach` with `VerifiedHandlerN`) | L-PDA, L-TOKACCT, #1 / #2 / #11 |
| 1 | InitEpochPool | hand | :403-445 (43) | `VerifiedHandlerEv` (pool) + 2-seed `PdaSpec [target, epoch u64]` + `mulDiv` (#5) | L-PDA |
| 2 | SubmitReceipt | hand | :463-546 (84; reads an Insurance receipt at raw offsets :496-497, 2 × `checkPdaKey` :518-519) | `VerifiedHandlerNEv 2` (chk, pool) + foreign-account field reads (`Query.word` on a non-program-owned slot with an owner spec) + `PdaSpec` | L-PDA |
| 3 | ClaimEpoch | hand | `claimPrefix` :550-603 (54) + `tokenMintToSigned` :610 | `CpiUpdate2` (chk, pool) + PDA-signed MintTo (L-MINTBURN) | L-MINTBURN |
| 4 | ApplyGovProposal | hand | :677-739 (63) + `applyAddTarget` :614-636, `applySetWeight` :645-668 | `VerifiedHandlerNEv 3` + `PdaSpec` + 4-way `DslBranch` on `actionKind` | L-PDA; #4 gap: 4-way branch with per-arm targets (`BranchHandlerN` is 2-way) |
| 5 | AllocRecord | hand | `allocRecPrefix` :742-759 (18) + Gov `allocTail` | `VerifiedCreateHandler` + L-CREATE (kind-selected tag / seed length) | L-CREATE, L-PDA |
| 6 | CloseReceiptCheckpoint | hand | :771-799 (29) + own `resolveDrainDest` :217-224 / `drainClosedAccount` :227-235 | L-CLOSE (dest alias) | L-CLOSE |
| 7 | CloseAppliedProposal | hand | :803-834 (32) | L-CLOSE + `PdaSpec` | L-CLOSE, L-PDA |
| 8 | VetoPendingActivation | hand | :843-912 (70) | `VerifiedHandlerNEv 2` + `PdaSpec` + `DslBranch` on `actionKind` | L-PDA; #4 gap: 3-way branch (`actionKind` 0 / 1 / 2) |

Dead: `checkForfeit` :449-455.

### Draft N-INC

- **Repo:** aeyakovenko/percolator-lean · **Labels:** `not-on-dsl`, `depends: lean-svm`
- **Title:** `[not-on-dsl] Incentives: 9/9 ops hand-written`
- **Body:**
  - [ ] **Ops 1 / 2 / 4 / 8** (IncentivesModule.lean:403-445, 463-546, 677-739, 843-912) → `VerifiedHandlerEv` / `NEv` with `PdaSpec` checks (L-PDA) and `DslBranch` on `actionKind`.
  - [ ] **Op 3 ClaimEpoch** :550-610 → `CpiUpdate2` + PDA-signed MintTo (L-MINTBURN).
  - [ ] **Op 5 AllocRecord** :742-767 → `VerifiedCreateHandler` + L-CREATE.
  - [ ] **Ops 6 / 7** :771-834 → L-CLOSE; delete the Incentives copies of `resolveDrainDest` / `drainClosedAccount` (:217-235, DUP-10).
  - [ ] **Op 0** :243-397 → cfg handler + a declared loop over the ≤ 15 genesis target accounts.
  - [ ] Delete dead `checkForfeit` :449-455.

  **Depends on (lean-svm):** aeyakovenko/lean-svm#128 #1 / #2 / #11 (open), #4 gap (N-way branch); L-PDA, L-MINTBURN, L-CREATE, L-CLOSE, L-TOKACCT.

---

## Oracles (OracleAdapter 2 ops + EwmaOracle 3 ops, all hand)

| op | name | status | hand-written spans | target DSL construct | blocker |
|---|---|---|---|---|---|
| A0 | InitAdapter | hand | OracleAdapter.lean:545-644 (89): optional ix tail at ≥ 60 / 92 / 117 bytes, optional 6th account | `VerifiedHandlerEv` (adp writes, exact-size fresh spec) + `ixOptU64` / `ixOptPubkey` (#28) + `optAccountWhen` (#11) | #28 pin-unused, #11 open |
| A1 | Crank | hand | :752-859 (93) + `parseOracleFeed` :407-515 (98) + `computeCrankStep` :651-684 (34) + hybrid :689-725 + `invokeOracleUpdate` :728-747 (20) + u128 math :319-384 | feed decode via `DslFeeds` (L-FEEDS); clamp / EWMA via `Scalar` + u128 primitives (L-U128); PDA-signed CPI to Core Op 4 as `invokeBoundSigned` (L-BOUNDCPI); `commitBasePublication` after the CPI (#3 writes-after-CPI) | L-FEEDS, L-U128, L-BOUNDCPI, #3 open |
| E0 | InitEwmaOracle | hand | EwmaOracle.lean:247-377 (116) + `verifyEwoPda` :174-195 (22) | `VerifiedHandlerEv` (cfg writes) + `requirePdaEq` (single seed, #19 pinned) + reads of the Core market as a foreign slot; optional settle feed (#11) | #11 open; #19 pin-unused |
| E1 | Crank | hand | :388-493 (98) + `cpiUpdateOracle` :213-231 (19) + `writeEwoPdaSeeds` :198-210 + feed / u128 path | as A1 | L-FEEDS, L-U128, L-BOUNDCPI, #3 |
| E2 | TriggerSettle | hand | :502-579 (63) + feed / u128 path | `VerifiedHandlerEv` with L-FEEDS reads | L-FEEDS, L-U128 |

### Draft N-ORACLES

- **Repo:** aeyakovenko/percolator-lean · **Labels:** `not-on-dsl`, `depends: lean-svm`
- **Title:** `[not-on-dsl] Oracles: 5/5 ops hand-written (Adapter Init / Crank, EWMA Init / Crank / TriggerSettle)`
- **Body:**
  - [ ] **EWMA Init** EwmaOracle.lean:247-377 → `VerifiedHandlerEv` + `requirePdaEq` (#19); delete `verifyEwoPda` :174-195.
  - [ ] **Adapter Init** OracleAdapter.lean:545-644 → `VerifiedHandlerEv` + `ixOpt*` (#28).
  - [ ] **Both Cranks** OracleAdapter.lean:752-859, EwmaOracle.lean:388-493 → `DslFeeds` decode (L-FEEDS), u128 `Scalar` (L-U128), `invokeBoundSigned` to Core Op 4 (L-BOUNDCPI); delete `parseOracleFeed` :407-515, `invokeOracleUpdate` :728-747, `cpiUpdateOracle` :213-231, the seed writers.
  - [ ] **TriggerSettle** EwmaOracle.lean:502-579 → `VerifiedHandlerEv` + L-FEEDS.

  **Depends on (lean-svm):** aeyakovenko/lean-svm#128 #3 / #11 (open), #19 / #25 / #26 / #28 (pinned, unused); L-FEEDS, L-U128, L-BOUNDCPI.

---

## Matchers (Matcher 3 + LimitMatcher 6 + OracleAmmMatcher 4, all hand)

| op | name | status | hand-written spans | target DSL construct | blocker |
|---|---|---|---|---|---|
| M0 | InitPropAmm | hand | Matcher.lean:179-207 (28) + `copyAllowedMarketsLoop` :142-156 | `VerifiedHandlerEv` + table copy (L-IDTABLE) | L-IDTABLE |
| M1 | UpdatePropAmm | hand | :212-230 (19) | `VerifiedHandlerEv` | none: portable now |
| M2 | PropAmmQuote | hand | :365-392 (25) + `scanBatchNotionals` :272-294, `quoteBatchOffersLoop` :320-360 (38), `checkMarketAllowedLoop` :158-172, `mulHi64` :244-255 | loop over the ix offer records writing the return block into ctx (`DslLoop` over ix records + `Writes`), u128 (L-U128), membership (L-IDTABLE) | #1 open, L-U128, L-IDTABLE |
| L0 | InitBook | hand | LimitMatcher.lean:621-640 (18) | `VerifiedHandlerEv` | none: portable now |
| L1 | PlaceOrder | hand | :647-707 (56) + `clearOrderSlot` :384-393 | `VerifiedHandlerEv` writing order slot `ix.slotIdx` (and the OCO partner slot) of the book account at computed offsets + OCO `condWrites` | none: portable now |
| L2 | FillOrders | hand | :712-741 (25) + `checkCallerIsPercolatorTradeWithMatcher` :350-380 (30) + `tryFillOrderSlot` :439-573 (107) + `scanAndFillSlotLoop` :576-592 + `fillBatchOffersLoop` :596-614 + `computeTriggerExecPrice` :414-433 | caller check via `DslIxSysvar` (#27); fill = loop over order slots with read-after-write (L-LEGLOOP-style) | #27 pin-unused, #1 open |
| L3 | CancelOrder | hand | :745-757 (13) | `VerifiedHandlerEv` (clear one slot) | none: portable now |
| L4 | CancelAll | hand | :761-770 (10) + `clearAllOrdersLoop` :396-409 | `zeroFillWrites` over the order table (#36) | #36 main |
| L5 | CrankTrailing | hand | :775-811 (31; reads the Core market's `lastOracleSlot` / mark) | `VerifiedHandlerEv` with a foreign read-only market slot + `condWrites` | none: portable now |
| A0 | InitOracleAmm | hand | OracleAmmMatcher.lean:791-871 (75) + `initAmmMarketsLoop` :683-761 (71) + `verifyOracleAdapterPda` :542-566 (23) + `checkNoDupMarketLoop` :630-640 + `seedAmmMinEquity` :775-781 | `VerifiedHandlerEv` + market table init (L-IDTABLE) + `requirePdaEq` with the adapter program id (L-PDA) | L-IDTABLE, L-PDA |
| A2 | OracleAmmQuote | hand | :1241-1279 (33) + `oracleAmmQuoteBody` :926-1237 (248) + `findAmmMarketSlotLoop` :587-600, `findPflLegSlotLoop` :569-584, `sumCorrGroupMmSideLoop` :604-627, `updateAmmRewardCounters` :877-894 + feed path | header `Query` (ctx, feed, lpPfl) + L-FEEDS decode + leg scans (L-LEGLOOP) + quote `Scalar` with u128 (L-U128) + return-block `Writes` | L-FEEDS, L-LEGLOOP, L-U128 |
| A3, A4 | Request / CancelAmmExit | hand | :1301-1315 (15), :1319-1327 (9) + `checkAmmExitAuth` :1283-1296 (14; reads the Core portfolio owner) | `VerifiedHandlerEv` (ctx writes) with a foreign read-only pfl slot | none: portable now |

### Draft N-MATCHERS

- **Repo:** aeyakovenko/percolator-lean · **Labels:** `not-on-dsl`, `depends: lean-svm`
- **Title:** `[not-on-dsl] Matchers: 13/13 ops hand-written (base 3, Limit 6, OracleAmm 4)`
- **Body:**
  - [ ] **Portable now** (`VerifiedHandlerEv`, one written account, slot writes at computed offsets, Core accounts as read-only foreign slots): M1 Matcher.lean:212-230; L0 LimitMatcher.lean:621-640; L1 :647-707; L3 :745-757; L5 :775-811; A3 / A4 OracleAmmMatcher.lean:1301-1327 (+ `checkAmmExitAuth` :1283-1296 as a `Query`).
  - [ ] **L4 CancelAll** :761-770 → `zeroFillWrites` (#36, needs N-PIN); delete `clearAllOrdersLoop` :396-409.
  - [ ] **L2 FillOrders** :712-741 → `DslIxSysvar` caller check (#27) replacing `checkCallerIsPercolatorTradeWithMatcher` :350-380; fill loop via L-LEGLOOP.
  - [ ] **M0 / A0 inits** Matcher.lean:179-207, OracleAmmMatcher.lean:791-871 → table ops (L-IDTABLE), `requirePdaEq` (L-PDA).
  - [ ] **M2 / A2 quotes** Matcher.lean:365-392, OracleAmmMatcher.lean:926-1279 → loops over offers / legs, L-FEEDS, L-U128.

  **Depends on (lean-svm):** aeyakovenko/lean-svm#128 #1 (open), #36 (main), #27 (pinned, unused); L-IDTABLE, L-LEGLOOP, L-FEEDS, L-U128, L-PDA.

---

## Draft N-PIN (cross-program prerequisite)

- **Repo:** aeyakovenko/percolator-lean · **Labels:** `not-on-dsl`, `depends: lean-svm`
- **Title:** `[not-on-dsl] Bump lean-svm 8e28b46 → main (73db0c3, #32–#38) and adopt the 13 pinned-but-unused #128 constructs`
- **Body:** Percolator pins lean-svm 8e28b46 (lake-manifest.json). lean-svm main adds #32 (ImplInAudit), #33 (`requirePostCpiAccount`), #34 (`DslSplSelfAuth*`), #35 (`VerifiedCloseHandlerSilent`), #36 (`zeroFillWrites` / `condQuery` / `putPubkey`), #37 (`VerifiedPostStageN`), #38 (`DslStageRunKit`): 7,814 added lines in 20 files (`git diff --stat 8e28b46 origin/main -- LeanSVM`). Every row above that says `main` waits on this bump.
  - [ ] bump + strict rebuild + ELF parity (the pin bump alone must not change any ELF).
  - [ ] adoption, one PR each, no lean-svm change: #19 `requirePdaEq` (Reward Init, EWMA Init), #20 `ExactAccountSpec` (Gov `checkRec` / `checkSized`, Vault `checkPvVault`, Insurance `checkInsPool`, Reward `checkRewardCfg` / `checkEpochAcc`, Core exact-size `Query.check`s), #21 `putU8` (Core Ops 14 / 16, Gov Ops 5 / 10), #22 / #24 forward SPL iff (Core 6 / 8 / 24, Gov Lock / Unlock, Reward Bid / Claim), #23 `DslPubkeyQuery` (Core `readFieldKey` / `readKey` / `checkTokenProgQuery`), #25 `DslFeeds`, #26 `invokeBoundSigned`, #27 `DslIxSysvar` (Limit Fill), #28 `DslIxOpt` (Core Op 2, Op 12 `loadOpt*`, Op 10 flag, Vault / OracleAmm `ammOptIxU64`, Insurance `minShares` / `minPayout`, Adapter Init), #29 `unpack6-8` (Core Op 12 header, Vault Op 0), #30 `VerifiedTailHandler` (Core 10 / 11 / 12), #17 `DslLiveness` / #18 `DslCpiTraceErr` (Vault W1, reject-before-CPI kits).

  **Depends on (lean-svm):** aeyakovenko/lean-svm#128 #32–#38 (landed on main, ungraded by us).
