# DSL primitives: patterns used ≥ 2× in Percolator that lean-svm should own (a3360a7 / pin 8e28b46 / lean-svm main 73db0c3)

Static. Every use site is file:line in `percolator-lean` a3360a7 (paths under `Percolator/`), every lean-svm
reference is `svm:` + path at the pin 8e28b46 unless marked **main**. Use counts are grep counts over the
program source (`*.lean`, `Core/`, `Core/Impl/`, `Governance/Impl/`; definitions excluded).

## How the list was built

1. Every hand-written span in NOT-ON-DSL.md was grouped by what it does (CPI build, PDA, account checks, loops,
   close, create, feed decode, arithmetic).
2. A group is a primitive candidate when it occurs ≥ 2 times across ops or programs **and** is not
   Percolator-specific money logic (the resolve sweep, the trade kernel and the NAV formula are app logic: they
   are dups, DUPS.md DUP-02 / DUP-04, not primitives).
3. Each candidate was checked against lean-svm#128 items 1–38 and against the code: `git grep` at the pin and at
   `origin/main`. Result per candidate: **exists, pinned, unused** (Percolator adoption only → handled by the
   percolator-lean drafts N-PIN / N-*; no lean-svm draft), **on main, unpinned** (pin bump → N-PIN), **gap** in an
   existing item (lean-svm draft, "Tracked in #128 item N"), or **new** (lean-svm draft).

## Overview

| id | pattern | uses (sites) | #128 | lean-svm state | lean-svm draft |
|---|---|---|---|---|---|
| P-SELFAUTH | payout from a self-owned vault PDA (src = authority) | Core Op 7 `withdrawTransferCall` Core/Impl/Withdraw.lean:65-72; Ops 9 / 21 / 25 `payoutSplCall` Core/Impl/VaultPayoutsDsl.lean:31; Op 12 fee `runLiqFeeCpi` Core/Impl/LiquidateDsl.lean:281 (5 ops) | #34 | **main** (`DslSplSelfAuth*`, 73db0c3), unpinned | none (N-PIN) |
| P-SILENT | close without an event | Core Op 19 `closeAccountHandler` Core/Impl/SimpleOpsDsl.lean:157 (forced `log64(0,…)`); Gov Op 9 `handleCloseProposal` GovernanceModule.lean:443-462 | #35 | **main** (`VerifiedCloseHandlerSilent`) | none (N-PIN) |
| P-ZEROFILL | zero-fill `Writes`, `condQuery`, `putPubkey` | Core/Impl/SimpleOpsDsl.lean:14-70 (Ops 5, 19); explicit zero `put`s in Ops 0 / 2 (75 words) | #36 | **main** (`DslCloseSilent.zeroFillWrites` :301, `condQuery` :439, `DslPubkeyQuery.putPubkey` :444) | none (N-PIN) |
| P-POSTSTAGE | DSL stage after a hand / DSL prefix, carrying its outputs | Core Op 0 Core/SimpleOps.lean:22-42 (check → CPIs → write), Op 2 :48-54 (validate → init re-reads 9 args), Op 13 Core/TradeAndLiqOps.lean:191-236, Op 17 :244-257; Vault pre-stages `withdrawClock` PercolatorVault.lean:1595, `requestClock` :1890; Core Op 7 `withdrawClock` Core/Impl/Withdraw.lean:76 | #37 | **main** (`DslPostStage.VerifiedPostStageN` :125) | none (N-PIN) |
| P-RUNKIT | run-level lemma kit for mid-pipeline stages | Verify bridges of Ops 0 / 2 / 13 / 17 (DUP-22) | #38 | **main** (`DslStageRunKit`), **gap**: no `AccountSpec.check` / `findMapList` / `Query.check` run lemmas | **L-RUNKIT** |
| P-PDA | PDA derive / verify / sign with ≥ 2 seeds | 13 `checkPdaKey` / `derivePda` calls + 3 verifiers + 7 seed writers (§ L-PDA) | #19 | pinned `requirePdaEq` (SolanaM, 1 seed), unused; **gap** | **L-PDA** |
| P-BOUNDCPI | CPI to a program whose key is pinned by a stored field | 14 live `sysInvokeSignedC` builders in 6 files | #26 | pinned `invokeBoundSigned` (constant target), unused; **gap** | **L-BOUNDCPI** |
| P-CREATE | PDA account create (rent transfer + allocate + assign, signed) | Core Op 0, Gov Op 6, Incentives Op 5, Insurance Op 0 (4) | #7 | pinned `VerifiedCreateHandler` with an opaque `createCpi`, unused; **gap** | **L-CREATE** |
| P-CLOSE | drain-and-tombstone close whose dest may alias the owner, and close as one step of a larger handler | Gov Ops 7 / 8 / 9, Incentives Ops 6 / 7, Vault Op 3 / 9 receipt, Insurance Op 3, Core Op 19 (9) | #35 / #10 | close at pin + silent close on main; **gap**: dest `dup_of` owner, close-as-step | **L-CLOSE** |
| P-MINTBURN | PDA-signed MintTo / Burn as a declared CPI | Incentives Op 3, Reward Op 3 (2) | — | Verify-level `TokenTransferAuto.MintBurnOp` only; **new** | **L-MINTBURN** |
| P-TOKACCT | token-account / mint validation as an `AccountSpec` | Gov ×3 helpers, Reward ×4, Vault ×1, Core Op 0 (≥ 9) | #8 | `Token2022.requireCollateralMint` (SolanaM), no spec form; **new** | **L-TOKACCT** |
| P-LEGLOOP | bounded loop over portfolio legs with a per-leg trailing account and read-after-write | 27 call sites of the 4 leg kernels in 9 files + Vault / OracleAmm leg scans | #1 / #11 / #15 | `DslLoop` (search only), **open** | **L-LEGLOOP** |
| P-IDTABLE | u64 id-list field ops: copy from ix, contains, subset, no-dup | Matcher ×2, Vault ×3, OracleAmm ×3, Core Op 23 ×1 (9) | #1 | none; **new** (DslLoop extension) | **L-IDTABLE** |
| P-FEEDS | Pyth / Chainlink / Switchboard decode with fid pin, E6 scale, slot age | `parseOracleFeed` OracleAdapter.lean:407-515, 7 call sites in 4 files | #25 | pinned `DslFeeds`, unused; **gap** (REVIEW-e48f1b4) | **L-FEEDS** |
| P-U128 | u128 mul / div and 10^k scaling | OracleAdapter.lean:319-384, Kernels.lean:216-232, Matcher.lean:244, Matchers/Impl mirrors (≥ 4 copies) | #5 | `DslArith` has `mulDivCeil` / `checkedMul`, no u128 / scale; **new** | **L-U128** |
| P-BALDELTA | balance read before and after a CPI | Reward Op 2 (RewardModule.lean:991-995), Reward Op 1 (:853-865), Vault Op 4 (`pvCheckTakeoverFee` PercolatorVault.lean:561-567) | #12 (refinement) | **open** | **L-BALDELTA** |
| P-ONCE | the declared compute compiles once (no SolanaM twin) | Core / Vault / Insurance (DUP-04, 4 twins + 2 `specialize`) | #16 | **open** (witness only) | **L-ONCE** |
| P-FRAME | generic "account outside the footprint is unchanged by commit" | Insurance frame kits (7 files, 5,100 raw lines), Oracles CpiFrame, Vault `localContract_apply_*` | #6 | **gap** | **L-FRAME** |
| P-BYTES | byte-congruence / read-after-write memory lemma kit | DUP-22 / DUP-26 / Matchers `writeU32_mem_outside` / Verify `u32_write_self` | — | partial (`HandlerCpiWriteback`), **new** | **L-BYTES** |
| P-EXACT | exact size + magic `AccountSpec` | Gov `checkRec` ×29 / `checkSized` ×9 sites; Vault `checkPvVault`; Insurance `checkInsPool`; Reward `checkRewardCfg` / `checkEpochAcc`; Core `Query.check (size == …)` | #20 | pinned `ExactAccountSpec`, unused | none (N-PIN) |
| P-OPTIX | optional trailing ix fields | Core Op 2 `optArg*` (InitOpsDsl.lean:40-85), Op 12 `loadOpt*` (LiquidateDsl.lean:308-311), Op 10 flag (TradeDsl.lean:140-144), `ammOptIxU64` (OracleAmmMatcher.lean:771), Adapter Init :587-626, Insurance `minShares` / `minPayout` | #28 | pinned `DslIxOpt`, unused | none (N-PIN) |
| P-UNPACK | strict account parse (cursor + non-dup) for ≥ 6 accounts | 238 `nextCursor` + 128 `requireNonDup` sites in 13 files; Core Op 12 split frames LiquidateDsl.lean:271-279 | #13 / #29 | pinned `unpack6-8`, unused | none (N-PIN) |
| P-SPLFWD | forward TransferChecked (user or PDA signer, src ≠ auth) | Core 6 / 8 / 24 `depositSplCall` Core/Impl/Cash.lean:57; Gov Lock GovernanceModule.lean:235, Unlock :287; Reward Bid RewardModule.lean:993, Settle sink :1072, Claim :1197 (8 ops) | #22 / #24 | pinned, unused | none (N-PIN) |
| P-TAIL | DSL header + kernel tail tied to a plan | Core Op 10 Core/Impl/TradeDsl.lean:135-153, Op 11 :199-231, Op 12 Core/Impl/LiquidateDsl.lean:306-455 (dead plan specs :92-235) | #30 | pinned `VerifiedTailHandler`, unused | none (N-PIN) |
| P-IXSYSVAR | instructions-sysvar caller check | LimitMatcher.lean:350-380 | #27 | pinned, unused | none (N-PIN) |
| P-POSTCPI | re-check owner / length after a CPI before reading | Core Op 23 quote read; Vault Op 3 / 9 exit gate (post-CPI pfl read) | #33 | **main** | none (N-PIN) |
| P-LIVE / P-TRACEERR | multi-tx liveness; reject-before-CPI trace | Vault W1 witnesses; Vault reject kits (TraceInv ~395 + PureAll ~108, REVIEW-33d2566) | #17 / #18 | pinned, unused | none (N-PIN) |

**Not primitives (app logic, see DUPS.md):** resolve / claim dust sweep (DUP-02), leg lookup by market id
(DUP-03, already expressible as `DslLoop.findMapList` over `pflLegsTable`), NAV / withdraw compute (DUP-04),
clock read (`getClockSlot`, exists as `LeanSVM.getClockSlot` svm:LeanSVM/Input.lean:845, DUP-06).

---

## Drafts for lean-svm (repo aeyakovenko/lean-svm, label `dsl-primitive`; titles in ISSUES-INDEX.md)

### L-PDA: multi-seed `PdaSpec` with a `Query` form (#19 gap)

- **Uses (percolator-lean a3360a7):**
  - verify by re-derivation, 1 seed (works with the pinned `requirePdaEq`): `verifyEwoPda` EwmaOracle.lean:174-195, `verifyRewAuthPda` RewardModule.lean:525-544.
  - 2+ seeds (does not fit `PdaSpec`, svm:LeanSVM/Verify/DslPdaAndDelta.lean:48): Gov `derivePda` GovernanceModule.lean:87-100 / `checkPdaKey` :103-106 with `[tag, k1, k2 (k2Len 0 / 8 / 32)]`, called at GovernanceModule.lean:173, :221, :359, :412 (+ inside `checkPdaKey` :105 and `allocPrefix` :113) and IncentivesModule.lean:265, :305, :429, :518, :519, :711, :713, :823, :881; Insurance pool `[tag, mkt, cooldown u64, (delay u64)]` `writeInsPoolPdaSeeds{,5,D}` InsuranceModule.lean:249-288; OracleAmm `verifyOracleAdapterPda` OracleAmmMatcher.lean:542-566 (another program's id).
  - sign only (seed group for `invoke_signed`): `writePvPdaSeeds` PercolatorVault.lean:599-609, `writeOracPdaSeeds` OracleAdapter.lean:519-529, `writeEwoPdaSeeds` EwmaOracle.lean:198-210, `writeRewPdaSeeds` RewardModule.lean:406-416; Core vault `systemAllocateSigned … TAG_DEX_VAULT dex bump` Core/SimpleOps.lean:36-37.
- **Why:** 23 hand sites (13 `checkPdaKey` / `derivePda` calls, 3 verifiers, 7 seed writers) in 8 programs build SHA-256 seed tables by byte offset; each verifier is a separate hand proof (`verifyEwoPda_act` / `verifyRewAuthPda_act` Verify/Promise6ProgCompanionSteps.lean:48-105, `verifyRewAuthPda_spec`, 396 lines per the #128 #19 entry).
- **Proposed shape:**
  ```lean
  inductive SeedSrc (ι : Type) | key (i : ι) | field (i : ι) (off len : UInt64) | ix (off len : UInt64) | const (bytes : List UInt8)
  structure PdaSpecN (ι : Type) where
    tag   : UInt32
    seeds : List (SeedSrc ι)          -- ≤ 15
    bump  : SeedSrc ι                 -- stored byte, ix byte, or `.const`
    prog  : Query.Key ι := .program   -- another program's id for cross-program PDAs
  def Query.requirePda (s : PdaSpecN ι) (acct : ι) (err : UInt64) : Query ι l Unit
  def Query.findPda    (s : PdaSpecN ι) : Query ι l (Pubkey × UInt8)          -- tryFindProgramAddress
  def PdaSpecN.signerGroup (s : PdaSpecN ι) (cur : Query.Cursor ι) : SolanaM (Ptr × Ptr)
  theorem requirePda_eval_ok_iff : (Query.requirePda s a e).eval x = .ok () ↔
      x.key a = createProgramAddress (seedBytes s x) (progKey s x)
  ```
- **Call sites after:** Gov `checkPdaKey voteRec progId TAG_GOV_VOTE prop voter 32` → `requirePda ⟨TAG_GOV_VOTE, [.key prop, .key voter], .const …⟩ voteRec GErr.pdaMismatch` inside the op's `read`; Insurance pool → `⟨TAG_INS_POOL, [.key mkt, .ix 1 8] ++ (if delay then [.ix 9 8] else []), .field pool bumpOff⟩`; signers → `spec.signerGroup cur` passed to `BoundCpiSpec.groups`.
- **Downstream:** aeyakovenko/percolator-lean (Gov, Incentives, Insurance, Vault, Reward, Oracles, OracleAmm, Core Op 0; DUP-07).
- **Tracked in** lean-svm#128 item 19.

### L-BOUNDCPI: bound CPI to a stored-key target, unsigned variant, ix-data builder (#26 gap)

- **Uses:** 14 live hand builders, each `writeInstruction` + `writeMeta` ×n + `writeAccountInfo` ×n + `sysInvokeSignedC`: Insurance `cpiDepositInsurance` InsuranceModule.lean:336-367 (unsigned, :366), `cpiWithdrawInsurance` :372-407, `systemAllocate/AssignInsPoolSigned` :292-332; Reward `cpiClaimReward` RewardModule.lean:568-601, `tokenBurnSigned` :547-565; Vault `cpiInitPvPortfolio` PercolatorVault.lean:964-981, `cpiVaultTransfer7` :1004-1045 (signed and unsigned arms :1042 / :1044), `cpiTakeoverLiquidateSigned` :1047-1092, inline Op 22 call :1224-1240, `cpiVaultAmmExit` :2000-2017; Adapter `invokeOracleUpdate` OracleAdapter.lean:728-747; EWMA `cpiUpdateOracle` EwmaOracle.lean:213-231. Dead: `TradeAndLiqOps.cpiCallMatcher` Core/TradeAndLiqOps.lean:294-310.
- **Why:** `invokeBoundSigned` (svm:LeanSVM/Verify/DslCpiBind.lean:37) takes `targetProg : Pubkey` as a value and `BoundCpiSpec` (:446) stores it as a constant field. Percolator's companions never hard-code Core's id: they pin it by comparing the program account with a stored field (e.g. `pubkeyEq percProg (vData + PvOff.percProg)` PercolatorVault.lean:2153, `same (.account matcherProg) (.field vault PvOff.allowedMatcherProg)` :2029), and several calls are unsigned (InsuranceModule.lean:366, PercolatorVault.lean:1044). Calling `invokeBoundSigned` with a key read at run time (#23 `pubkeyField`) may already work but is untested (no strict-cert gate takes a non-constant target), and `BoundCpiSpec` cannot express it. So the ask narrows to: a read-dependent target in `BoundCpiSpec`, an unsigned variant, a declarative ix-data builder, and a strict-cert gate for a run-time target.
- **Proposed shape:**
  ```lean
  structure BoundCpiSpec (ι α β : Type) where
    target    : Query.Key ι                    -- was `targetProg : Pubkey`; `.const k` keeps today's form
    progSlot  : ι
    data      : α → UInt64 → β → IxBytes        -- declarative [u8 op, u64 amount, …] instead of a raw ByteSlice
    entries   : α → UInt64 → β → List (ι × Bool × Bool)   -- slot, writable, signer
    signer    : Option (PdaSpecN ι)            -- none = plain invoke
  theorem BoundCpiSpec.trace : … → BoundCpiTrace (x.key s.target) … ∧ metas = s.entries … ∧ signer = s.signer.map pda
  ```
- **Call sites after:** `cpiVaultTransfer7 percProg accs7 IxOp.withdrawCollateral payout vaultKey bump 1 …` → `after := coreAmountCpi IxOp.withdrawCollateral (fun _ _ b => b.payout) (signer := some vaultAuthSpec)` with `coreAmountCpi` declared once for Core Ops 6 / 7 / 8 / 9 / 21 / 24 / 25 (DUP-11).
- **Downstream:** aeyakovenko/percolator-lean (Vault, Insurance, Reward, Oracles).
- **Tracked in** lean-svm#128 item 26.

### L-CREATE: declared PDA account create for `VerifiedCreateHandler` (#7 gap)

- **Uses:** Core Op 0 vault Core/SimpleOps.lean:33-38 (`systemTransfer` if short of rent, `systemAllocateSigned 165`, `systemAssignSigned`, `tokenInitializeAccount3`); Gov `allocTail` GovernanceModule.lean:119-124 (Gov Op 6 via :480-482, Incentives Op 5 via IncentivesModule.lean:765-767); Insurance Op 0 InsuranceModule.lean:417-482 with `systemAllocateInsPoolSigned` / `systemAssignInsPoolSigned` :292-332.
- **Why:** `VerifiedCreateHandler.createCpi` (svm:LeanSVM/Verify/DslLifecycle.lean:182-195) is an arbitrary `SolanaM`, so the create is outside the declaration; the 4 sites hand-write the same rent-top-up + allocate + assign sequence and re-prove its effect (`systemAllocateInsPoolSigned_effect` Insurance/Proofs/Insurance.lean:1682-1958, 277 L; `op0_alloc_pres` InsuranceOp0Frame.lean:16-112).
- **Proposed shape:** `def systemCreatePda (payer target sys : ι) (space : β → UInt64) (owner : Query.Key ι) (seeds : PdaSpecN ι) (topUp : Bool := true) : α → UInt64 → β → Query.Cursor ι → SolanaM Unit` usable as `createCpi`, with `systemCreatePda_effect : post.accts target = mkCreatedAcct key owner lam space zeros ∧ payer lamports −= topUp` and a strict-cert gate; optional `then := splInitializeAccount3 mint authority` for token accounts.
- **Call sites after:** Gov Op 6 → `VerifiedCreateHandler` with `createCpi := systemCreatePda payer voteRec sys (fun _ => VoteRecord.size) .program ⟨TAG_GOV_VOTE, [.key prop, .key voter], …⟩`; Core Op 0 → `createCpi := systemCreatePda admin vaultPda sys 165 (.key tokProg) dexVaultSpec (then := initAccount3 mint vaultPda)`.
- **Downstream:** aeyakovenko/percolator-lean (Core Op 0, Gov Op 6, Incentives Op 5, Insurance Op 0).
- **Tracked in** lean-svm#128 item 7.

### L-CLOSE: drain close with an aliasing dest and close-as-a-step (#35 / #10 gap)

- **Uses:** `drainClosedAccount` GovernanceModule.lean:74-82 (Gov Ops 7 / 8 / 9 at :401, :440, :462) and its copy IncentivesModule.lean:227-235 (Ops 6 / 7 at :799, :834); `resolveDrainDest` GovernanceModule.lean:64-71 / IncentivesModule.lean:217-224 (dest = owner via the dup index); Vault `pvCloseReceipt` PercolatorVault.lean:1549-1556 inside Op 3's `withdrawAfter` (:1560) and Op 9; Insurance Op 3 `closeAction` (Query.Close, InsuranceModule.lean:919-929); Core Op 19 `CloseWithTombstone`.
- **Why:** lean-svm main has `VerifiedCloseHandlerSilent` (#35), but (a) the dest may be the owner account itself (dup marker), which `LocalTxSetup` Nodup excludes and `CloseWithTombstone` cannot declare (#10, REVIEW-4289bb8 §2); (b) a close cannot be one step of a `CpiUpdate2` (Vault burns the last shares and closes the receipt in the same handler).
- **Proposed shape:** `CloseWithTombstone.dest : DestRole := .distinct | .dupOf (i : ι)`; `Writes.closeTo (target dest : ι) (tombstone : UInt32)` usable inside `fields₂` / `after`, with `closeTo_effect` (all lamports to dest, tombstone at 0, reaped at commit).
- **Call sites after:** Gov Op 7 → `VerifiedCloseHandlerSilent { target := .escrow, dest := .dupOf .owner, … }`; Vault Op 3 → `fields₂ := if b.newRecSh == 0 then Writes.closeTo .receipt .owner MAGIC_CLOSED else …`.
- **Downstream:** aeyakovenko/percolator-lean (Gov, Incentives, Vault, Core Op 19).
- **Tracked in** lean-svm#128 items 35 and 10.

### L-MINTBURN: PDA-signed MintTo / Burn as declared CPI effects (new)

- **Uses:** Incentives Op 3 `tokenMintToSigned tokProg mint destTok incAuth payout TAG_INC_MINT cfgKey bump` IncentivesModule.lean:610 (lean-svm `CPI.tokenMintToSigned` svm:LeanSVM/CPI.lean:142); Reward Op 3 `tokenBurnSigned` RewardModule.lean:1064 (own builder :547-565, a signed copy of `CPI.tokenBurn` svm:LeanSVM/CPI.lean:165).
- **Why:** `SplTransferCall` (svm:LeanSVM/Verify/VerifiedCpiHandler.lean:836) has backward / forward theorems; MintTo / Burn have only the Verify-level `TokenTransferAuto.MintBurnOp` (svm:LeanSVM/Verify/TokenTransferAuto.lean:150-502). Percolator re-proves the MintTo checks by hand (`splV1_mintTo_checks` Incentives/Proofs/IncentivesClaim.lean:822-850, `splV1_mintTo_auth_checks` IncentivesPdaBind.lean:388-413).
- **Proposed shape:** `structure SplMintBurnCall (ι α β) where op : MintBurnOp; mint dest auth tokProg : ι; amount : α → UInt64 → β → UInt64; signer : Option (PdaSpecN ι)` with `run`, `backward_ok`, `fwd_ok` (supply / balance deltas, frame) mirroring `SplTransferCall`, usable as `CpiUpdate2.after`.
- **Call sites after:** Incentives Op 3 → `CpiUpdate2 { first := .chk, second := .pool, …, after := mintCall.toAfter }` with `mintCall := ⟨.mintTo, .mint, .destTok, .incAuth, .tokProg, fun a _ _ => a.payout, some incMintSpec⟩`; Reward Op 3 burn arm → `⟨.burn, .targetMint, .targetEscrow, .rewAuthPda, …⟩`.
- **Downstream:** aeyakovenko/percolator-lean (Incentives Op 3, Reward Op 3).
- **Tracked in:** new (closest: #128 item 3, CPI as a declared effect).

### L-TOKACCT: token-account and mint validation as `AccountSpec`s (new)

- **Uses:** Gov `checkSplMint` GovernanceModule.lean:128-133, `checkUserSplAccount` :138-144, `checkSplAccount` :148-153 (Gov Ops 0 / 1 / 2, Incentives Op 0); Reward `checkInitializedTokAcc` RewardModule.lean:499-520 (×3 in Op 0 at :721, :722, :774), `checkToken2022MintTlv` :448-461, `rejectMintExt` :437-439, `isNativeMint` :488-496; Vault `checkSplTokenOwnerPtr` PercolatorVault.lean:622-625; Core Op 0 and Reward Op 0 `Token2022.requireCollateralMint` (Core/SimpleOps.lean:33, RewardModule.lean:715).
- **Why:** every token-touching op checks owner = token program, mint, authority, initialized state, close authority and Token-2022 extensions by hand before the CPI; the CPI theorems then need the same facts as premises (`SplChainPreV1` svm:LeanSVM/Verify/DslSplForwardCall.lean:24).
- **Proposed shape:** `AccountSpec.splToken (prog : Query.Key ι) (mint : Query.Key ι) (owner : Query.Key ι) (opts : TokOpts := {initialized := true, noCloseAuth := true, noDelegate := false})` and `AccountSpec.splMint (prog) (decimals : Option (Query ι l UInt8)) (freezeNone : Bool) (ext : ExtPolicy)`, each with `_eval_ok_iff` that produces the `SplChainPre*` fields directly.
- **Call sites after:** Reward Op 0 `checkInitializedTokAcc quoteVault quoteTokProg quoteMint rewAuthPda` → spec `(quoteVault, .splToken (.account quoteTokProg) (.account quoteMint) (.account rewAuthPda))` in the handler's `specs`.
- **Downstream:** aeyakovenko/percolator-lean (Gov, Incentives, Reward, Vault, Core Op 0).
- **Tracked in:** new (relates to #128 item 8).

### L-LEGLOOP: leg loop with a per-leg trailing account and read-after-write (#1 / #11 / #15 gap)

- **Uses:** `Kernels.checkAllLegsFreshLoop` Core/Kernels.lean:387-416 (Ops 7 / 11 / 12 / 13 via freshCtx), `syncLegMargins` :560-605, `settleAndRefreshLeg` :794-823 (Ops 10 / 12 / 13) — 27 call sites of these four in 9 files; Vault `verifyLegMarketEntryKLoop` PercolatorVault.lean:660-711 and `scanPvPflPosPnlLoop` :718-748 (Ops 2 / 3 / 5 / 9 via `loadFreshPvNav` :753-767); OracleAmm `sumCorrGroupMmSideLoop` OracleAmmMatcher.lean:604-627 and `findPflLegSlotLoop` :569-584; Core Op 23 `prepOffersLoopDsl` / `settleOffersLoopDsl` Core/Impl/TradeMatcherDsl.lean:167-259; LimitMatcher `scanAndFillSlotLoop` / `fillBatchOffersLoop` LimitMatcher.lean:576-614.
- **Why:** pinned `DslLoop` (svm:LeanSVM/Verify/DslLoop.lean, `SlotTable` + `findMapList`) only searches; the money ops need "for each open leg j: account `trail[k(j)]` is the leg's market (key = leg.market, owner, size, magic), read its fields, compute, write leg j (and maybe the market)", with reads after earlier writes. That is #1's open part plus #11 (trailing accounts) and #15 (as a pre-stage of `CpiUpdate2`).
- **Proposed shape:** `def Query.forLegs (t : SlotTable ι) (active : Leg → Bool) (acct : TrailRole ι) (body : (j : Nat) → Query.Cursor ι → Query ι l γ) (comb : δ → γ → δ) : Query ι l δ` (read-only fold) and `Writes.forLegs (t) (f : j → Writes)` (per-leg writes), with `forLegs_eval` as a `List.foldl` over `List.range t.count` and a read-after-write lemma for a body that writes only slot j.
- **Call sites after:** Core Op 7 `withdrawClock` → `pre := Query.forLegs pflLegsTable isOpen (.trailMarket LegOff.market) freshCheck`; Vault NAV → `Query.forLegs … posPnlOfLeg (· + ·)`.
- **Downstream:** aeyakovenko/percolator-lean (Core 7 / 10 / 11 / 12 / 13 / 23, Vault 2 / 3 / 5 / 9, OracleAmm, LimitMatcher).
- **Tracked in** lean-svm#128 items 1, 11, 15.

### L-IDTABLE: id-list table ops (new, DslLoop extension)

- **Uses:** copy `copyAllowedMarketsLoop` Matcher.lean:142-156 / `copyPvMarketsLoop` PercolatorVault.lean:455-469; membership `checkMarketAllowedLoop` Matcher.lean:158-172 / `checkPvMarketAllowedLoop` PercolatorVault.lean:471-485 / `findAmmMarketSlotLoop` OracleAmmMatcher.lean:587-600; subset `checkSubsetMarketsLoop` PercolatorVault.lean:487-500; no-dup `checkNoDupMarketLoop` OracleAmmMatcher.lean:630-640 / `checkDistinctMarketIdDsl` Core/Impl/TradeMatcherDsl.lean:141-155; init `initAmmMarketsLoop` OracleAmmMatcher.lean:683-761.
- **Why:** 9 loops, 4 programs, the same 3 operations on a `[count, u64 × N]` field; each has its own hand proof.
- **Proposed shape:** `structure IdTable (ι) where acct : ι; countOff baseOff : UInt64; cap : Nat`; `Query.idContains (t) (x) : Query ι l Bool`, `Query.idIndex`, `Query.idSubset (t₁ t₂)`, `Query.idNoDup`, `Writes.idCopyFromIx (t) (ixOff n)`, each with an `_eval_iff` stated on `List UInt64`.
- **Call sites after:** Vault Op 4 `checkPvMarketAllowedLoop vData mid 0 vCount` → `check (← idContains vaultMarkets mid) VErr.marketNotAllowed`.
- **Downstream:** aeyakovenko/percolator-lean (Matcher, Vault, OracleAmm, Core Op 23; DUP-09).
- **Tracked in:** new (relates to #128 item 1).

### L-FEEDS: DslFeeds gaps for Percolator's oracle reads (#25 gap)

- **Uses:** `OracleAdapter.parseOracleFeed` OracleAdapter.lean:407-515 (98 L), called at OracleAdapter.lean:784 and :828, EwmaOracle crank :443 and settle, Vault NAV path (`pvDepositPairAligned` PercolatorVault.lean:798-832), OracleAmm quote; Audit mirrors `readPythV2` Oracles/Audit/OracleAdapter.lean:113-121, Matchers `decodeFeedQuote` Matchers/Impl/Common.lean:351-402.
- **Why:** REVIEW-e48f1b4 §6: `DslFeeds.PythV2Valid` (svm:LeanSVM/Verify/DslFeeds.lean:365) is not a drop-in: no E6 price scaling, the feed id is mandatory (Percolator pins it only under `FLAG_PIN_FID`), freshness is time-based only (Percolator also bounds slot age), and conf is checked raw (Percolator checks `conf ≤ price · maxConfBps`).
- **Proposed shape:** `structure FeedReadCfg where kind : FeedKind; fid : Option Pubkey; maxAgeSlots maxAgeSec : Option UInt64; maxConfBps : Option UInt64; scaleE6 : Bool`; `Query.readFeed (i : ι) (cfg) : Query ι l (price conf : UInt64)` with `readFeed_eval_ok_iff` exporting `FeedFreshSlot ∧ FeedFreshTimeSkew ∧ conf bound ∧ price = scaleE6 raw expo`.
- **Call sites after:** Adapter crank `parseOracleFeed feed …` → `let (p, c) ← Query.readFeed .feed ⟨feedType, pinnedFid?, maxAge, …⟩` in the header `Query`.
- **Downstream:** aeyakovenko/percolator-lean (Oracles, Vault, OracleAmm; DUP-32).
- **Tracked in** lean-svm#128 item 25.

### L-U128: u128 arithmetic and decimal scaling in `DslArith` (new)

- **Uses:** `divU128By64` / `divU128By64Ceil` OracleAdapter.lean:319-334, `scaleU64ToE6` / `Ceil` / `scaleU128ToE6` :352-384, `pow10Loop` :337; `mulHi64` Core/Kernels.lean:216-222 and Matcher.lean:244-255; `mulDiv64CeilSat` Core/Kernels.lean:226, `mulDiv64Sat` :712; mirrors `divU128By64Pure` Matchers/Impl/Common.lean:305-316; specs re-proved in Matchers/Proofs/OracleAmmFeed.lean:100-181 (fuzzy F111).
- **Why:** feeds and prices need 128-bit intermediates; today each program carries SolanaM helpers plus pure mirrors plus specs.
- **Proposed shape:** `Scalar.mulHi (a b)`, `Scalar.divU128 (hi lo d) (ceil : Bool)`, `Scalar.scaleE6 (v expo) (ceil : Bool)`, each with `toNat` specs (`(mulHi a b).toNat = a.toNat * b.toNat / 2^64`) and strict-cert lowering.
- **Downstream:** aeyakovenko/percolator-lean (Oracles, Core kernels, Matcher, OracleAmm; DUP-08).
- **Tracked in:** new (extends #128 item 5).

### L-BALDELTA: balance read before and after a CPI (#12 refinement)

- **Uses:** Reward Op 2 `preBal` / `tokenTransferChecked` / `postBal` / `received := postBal − preBal` RewardModule.lean:991-995; Reward Op 1 `preQ` / `cpiClaimReward` / `postQ` / `pulled := postQ − preQ` RewardModule.lean:853-865; Vault Op 4 `pvCheckTakeoverFee` PercolatorVault.lean:561-567 (`postFee − preFee` around Core Op 12).
- **Why:** both credit the *measured* delta, not the requested amount (fee-on-transfer safety). `CpiUpdate2` writes before the CPI and has no post-CPI read; #12 names this as a refinement (comment on lean-svm#128 from the Reward port).
- **Proposed shape:** `CpiUpdate2.withDelta (acct : ι) (off : UInt64) (k : α → UInt64 → β → UInt64 → Writes)` running the CPI, re-reading `acct[off]` (after `requirePostCpiAccount`, #33) and emitting `k … (post − pre)`; theorem: `delta = post − pre ∧ post.acct = …`.
- **Call sites after:** Reward Op 2 → `bidAction.withDelta .targetEscrow 64 (fun a _ b received => receiptWrites received)`.
- **Downstream:** aeyakovenko/percolator-lean (Reward Ops 1 / 2, Vault Op 4).
- **Tracked in** lean-svm#128 item 12.

### L-ONCE: compile the declared compute directly (#16)

- **Uses:** DUP-04: Core/Impl/Withdraw.lean:88-109, PercolatorVault.lean:1436-1483 and :1802-1836, InsuranceModule.lean:694-761 (`*Spec` + `*Run` + `_run_eq`); Insurance `Query.specialize` substitutions InsuranceModule.lean:942-956, :962-966.
- **Why:** 4 computes exist twice (Scalar declaration + hand SolanaM twin + rfl bridge) and Insurance Op 4 compiles hand code in place of its declared `Query`; the docstrings blame nested `Scalar.bind` join points (REVIEW-68dc15a).
- **Proposed shape:** no new API; a lowering fix so that `Scalar` do-blocks with mid-chain `require` and `Query.branch` over `word` reads compile as is, plus a strict-cert gate on the 4 Percolator shapes.
- **Downstream:** aeyakovenko/percolator-lean (Core Op 7, Vault Ops 3 / 5, Insurance Ops 2 / 4).
- **Tracked in** lean-svm#128 item 16.

### L-RUNKIT: the run lemmas `DslStageRunKit` still lacks (#38 gap)

- **Uses:** `freshSpec_check_ok` Verify/InitDexDslSpec.lean:245-295 (51), `dexSpec_check_ok` Verify/CreateMarketDslSpec.lean:107-153 (47), `progSpec_check_ok` Verify/ClaimResolvedDslSpec.lean:385-445 (61), `findLegIdx{2,3}_run_iff` Verify/ClearDeadLegDslSpec.lean:59-161 / Verify/ClaimResolvedDslSpec.lean:239-341 (103 + 103), `check_run_iff` ×2, `writeU64_mem_byte` ×2 (42 + 42).
- **Why:** the eval-level facts exist (`checkSpecs_eval_ok_iff` svm:LeanSVM/Verify/VerifiedHandler.lean:499, `guardedRead_eval_ok_iff` :565, `findMapList_eval_pure` / `findMapList_bounded` svm:LeanSVM/Verify/DslLoop.lean:139-148), and main's `DslStageRunKit` (73db0c3) adds whole-handler run lemmas (`vh*_run_ok_elim`, `decodeSlots_dirty`, `commitTx_*`). What is missing is the run-level form of a single combinator inside a stage that does not start at the parse prefix: `git grep` on origin/main for theorems named `*check*run*`, `*findMapList*run*`, `*AccountSpec*run*` returns none, and those are exactly the Percolator bridges below. A per-combinator `run_ok_iff` (or a documented `run = eval` corollary for `bounded` queries at a mid-pipeline state) would let them be deleted.
- **Proposed shape:** `AccountSpec.check_run_iff (spec) (i) : (spec.check i).run cur s = .ok () t ↔ t = s ∧ spec.Sat (decode cur s) i`; `findMapList_run_iff` (generic over the element query); `Query.check_run_iff`; `wordStores_readU64_mem` (byte-level read-after-write).
- **Downstream:** aeyakovenko/percolator-lean (Verify bridges of Ops 0 / 2 / 13 / 17; DUP-22).
- **Tracked in** lean-svm#128 item 38.

### L-FRAME: generic commit frame by footprint (#6 gap)

- **Uses:** Insurance/Proofs/InsuranceCpiFrames.lean (868 raw), InsuranceDirectFrame.lean (809), InsuranceFrameKit.lean (987), InsuranceOp0Frame.lean (911), InsuranceOp2Frame.lean (698), InsuranceOpFrames.lean (621), InsuranceOwnerFrame.lean (206); Oracles/Proofs/OraclesCpiFrame.lean (499); Vault `localContract_apply_lamports` / `_other` Vault/Proofs/VaultExitFwd.lean:362-400 (= VaultWitness248.lean:56-94).
- **Why:** each re-proves "an account not among the tx's writable metas (or not owned by the writing program) is unchanged by `commitTx` / the CPI" for its own op list; REVIEW-47ccb3a §4 measured 4,858 lines in the Insurance kits alone.
- **Proposed shape:** `theorem commitTx_unchanged_of_not_writable (h : k ∉ writableKeys metas) : (commitTx s r).accts k = s.accts k` and `cpi_unchanged_of_owner (h : (s.accts k).owner ≠ callee ∧ k ∉ signerWritable)`; a `Footprint` record per declared handler (writes ⊆ targets) with `nonTarget_unchanged` derived for every `VerifiedHandler*` / `CpiUpdate2`.
- **Downstream:** aeyakovenko/percolator-lean (Insurance, Oracles, Vault proofs; DUP-27).
- **Tracked in** lean-svm#128 item 6.

### L-BYTES: byte-congruence and memory read-after-write kit (new)

- **Uses:** `ewo_ba_{u16,u32,u64,pk}_eq` Oracles/Proofs/EwmaPyth.lean:20-64 ≅ `byteArrayRead*_eq_of_bytes` Oracles/Proofs/OracleAdapterCrankFrame.lean:12-55; `ewo_ba_readU64_of_mem` EwmaPyth.lean:387-454 = `readU64_byteArray_of_mem` OracleAdapterCrankFrame.lean:236-303 (68 + 68, exact); `writeU64_mem_byte` / `readU64_mem_byte` / `readU64_congr` Verify/ClearDeadLegDslSpec.lean:165-267 = Verify/InitDexDslSpec.lean:22-88, :441-455; `writeU32_mem_outside` Matchers/Proofs/MatcherSvm.lean:265-295 ≅ Matchers/Proofs/FootKit.lean:161-190; `u32_write_self` Verify/AbstractSimpleSpecs.lean:1417-1444 ≅ `writeU32_readU32_self` Verify/PromiseCoreWindDownFwd.lean:394-421; `readU64_of_mem_eq` Vault/Proofs/VaultCpiWithdraw.lean:616-631.
- **Why:** 7 copies in 4 programs of the same memory facts; lean-svm has only scattered relatives (`byteArrayReadU64_patch_disjoint` svm:LeanSVM/Verify/HandlerCpiWriteback.lean:219, `byteArrayReadU32_patch64_outside` svm:LeanSVM/Verify/HandlerCpiValidate.lean:212).
- **Proposed shape:** one `LeanSVM.Verify.MemBytes` module: `byteArrayRead{U8,U16,U32,U64,Pubkey}_congr`, `readU*_byteArray_of_mem`, `writeU*_mem_outside`, `writeU*_readU*_self`, `writeU64_mem_byte`, all `@[simp]`-ready.
- **Downstream:** aeyakovenko/percolator-lean (DUP-22, DUP-26, DUP-30).
- **Tracked in:** new.
