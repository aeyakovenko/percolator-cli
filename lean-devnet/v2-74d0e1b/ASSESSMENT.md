# percolator-lean v2 (74d0e1b) — assessment for percolator-cli and the mainnet bounty (2026-12-05)

Upstream commit `74d0e1ba191f5743035031df8e1f63beaad81a46` ("v2: S1(a) bankruptcy-only ADL, S2 4-bucket fee split,
compact ABI, native lean-svm W1-W4 proof suite"), compared with what mainnet runs: core / oracle_adapter /
reward_module `e3e534d`, OracleAmmMatcher `217e27a`. Nothing was sent to any cluster for this assessment (source
reading, a local build, and the repo's LiteSVM suite only). Program source was not modified.

## Headline

1. **v2 deletes insurance fronting.** `maxFrontBps`, `maxInsDrawBps`, `insFronted` and `realizeFrontedPnl` are gone.
   The only code that reduces `Market.insurance` in v2 is `WithdrawInsurance` (the LP's own payout) and the
   orphan-insurance sweep of a RESOLVED market with zero LP shares. The round-5 plan ("re-create BTC/ETH with
   `maxFrontBps = 10000`", `scripts/lean-mainnet-r5-fronting.ts`) **cannot be carried out on v2**. That is a decision
   for the user: r5 with fronting on e3e534d, or v2 without fronting (section 5).
2. **An in-place upgrade of the mainnet program ids is NOT safe.** Every existing Dex, Market, adapter cfg and AMM ctx
   has a different size and v2 checks sizes with `==`. All funds on the current DEX would be frozen (section 1).
3. **The dust pin (shortfall-0 self-liquidation) is fixed.** `WithdrawInsurance` still gates on `adl == ADL_ONE`, and
   a *real* bankruptcy still pins it until healed (section 2).
4. **S2 is option (f) from `/tmp/bugs.md`**, implemented as written there.
5. All 8 production `.so` built here are byte-identical to the sha256 constants upstream pins in
   `Percolator/Verify/MainnetFacts.lean` (section 3).

## 1. ABI changes vs e3e534d

### Account layouts

| account | e3e534d | v2 | change |
|---|---|---|---|
| `Dex` | 208 B | **128 B** | removed `unused32B`@8, `feeVault`@104, `createFee`@152, `totalSurplus`@192 |
| `Market` | 416 B | **368 B** | removed `maxFrontBps` (u16@6), `unused32B`@80, `maxInsDrawBps`@200, `insFronted`@232 |
| `Portfolio` / `Leg` | 976 B / 104 B | 976 B / 104 B | unchanged (`PflOff`, `LegOff` identical) |
| `InsReceipt` | 88 B | 88 B | unchanged |
| OracleAdapter cfg | 352 B | **312 B** | removed `unused32B`@8 and `lastEwmaSlot`@344 |
| OracleAmm ctx | 1744 B | **1712 B** | removed `unused32B`@144; `slotsBase` 336 -> 304; per-slot layout (176 B) unchanged |
| PercolatorVault | 296 B | **264 B** | removed `unusedU8`@5, `unused32B`@8; `allowedCount` 6 -> 5 |
| PropAMM ctx (Matcher) | 272 B | 272 B | unchanged; `matcher.so` is byte-identical to the earlier build |
| RewardCfg / EpochState / BidReceipt | 400 / 104 / 120 | same | source unchanged, but the binary changes (it checks `MktOff.size`, `DexOff.size` and reads `rewardRecipient` / `rewardAccrued` at the new offsets) |

`Dex` v2 offsets: magic 0, version 4 (still 2), vaultBump 5, decimals 6, allowFreeze 7, quoteMint 8, vaultPda 40,
nextMarketId 72, nextPortfolioId 80, vaultBalance 88, totalCapital 96, totalInsurance 104, totalResidual 112,
totalRewards 120.

`Market` v2 offsets: magic 0, status 4, deficitMode 5, marketId 8, dex 16, oracleAuth 48, markPrice 80,
lastOracleSlot 88, windDownSlot 96, exitWindow 104, maxStaleness 112, lastRampSlot 120, imBps 128, mmBps 136,
liqFeeBps 144, tradeFeeBps 152, maxMoveBps 160, maxOi 168, realizedPool 176, insurance 184, totalPosPnl 192,
totalInsShares 200, oiLong 208, oiShort 216, rawBasisLong 224, rawBasisShort 232, adlLong 240, adlShort 248,
kLong 256, kShort 264, resolvedNum 272, resolvedDen 280, activeLegs 288, minMm 296, rewardBps 304,
rewardAccrued 312, rewardRecipient 320, fundingCfg 352, premiumEwma 360.
(Old -> new shift: -32 from `markPrice` to `maxMoveBps`, -40 for `maxOi`..`insurance`, -48 from `totalPosPnl` on.)

Adapter cfg v2: magic 0, pdaBump 4, feedType 5, quoteFeedType 6, flags 7, percProg 8, market 40, feedAccount 72,
maxFeedAge 104, maxConfBps 112, fundingBpsPerStep 120, feedOwner 128, feedId 160, quoteFeed 192,
quoteFeedOwner 224, quoteFeedId 256, ewmaAlphaBps 288, ewmaPrice 296, ewmaMaxDevBps 304.

OracleAmm ctx v2: magic 0, status 4, seq 8, quotesBase 16, baseSpreadBps 144, reduceSpreadBps 152, maxSkewBps 160,
paused 168, allowedCount 169, crossBetaBps 170, toxicFlowMaxBps 172, basisSurchargeBps 174, allowedMarkets 176,
impactBps 240, confMultBps 248, maxUtilBps 256, quadImpactBps 264, volMultBps 266, ewmaDecaySlots 268,
percolatorProg 272, slotsBase 304 (8 x 176).

### Instructions (core)

| op | e3e534d | v2 |
|---|---|---|
| 0 `InitDex` | 7 accounts (incl. `feeVault`), data >= 20: `[op, vaultBump, decimals, allowFreeze, createFee u64, rentLamports u64]` | **6 accounts** `dex(W), admin(S), mint, vaultPda(W), tokProg, sysProg`; data >= 12: `[op, vaultBump, decimals, allowFreeze, rentLamports u64 @4]` |
| 1 `UpdateCreateFee` | always 102 | **removed** (123 `invalidInstruction`) |
| 2 `CreateMarket` | 8 accounts (incl. `creatorTok, feeVaultTok, tokProg`), data 100 / 140: `maxFrontBps u16@2`, then u64s @4: initPrice, exitWindow, maxStaleness, fundingCfg, imBps, mmBps, liqFeeBps, tradeFeeBps, maxMoveBps, maxInsDrawBps, maxOi, minMm; rewardBps@100, recipient@108 | **5 accounts** `dex(W), mkt(W), mint, oracleAuth, creator(S)`; data >= 81, u64s from **offset 1**: initPrice@1, imBps@9, mmBps@17, liqFeeBps@25, tradeFeeBps@33, maxMoveBps@41, maxOi@49, exitWindow@57, maxStaleness@65, minMm@73; optional (len >= 121) rewardBps@81 + rewardRecipient@89; optional (len >= 129) fundingCfg@121. **`minMm > 0` is mandatory** (else 103). To set `fundingCfg` the 40-byte reward block must be present. No create fee. |
| 3 `UpdateMarketAuth` | always 102 | **removed** (123) |
| 12 `Liquidate` | mode 0 allowed on any liquidatable leg | adds `require (mode == 1 || shortfall > 0)`: **mode 0 on a solvent leg fails 103**; mode 1 on a bankrupt leg still fails 107. Accounts and data unchanged. |
| 20 `SweepSurplus` | sweeps `totalSurplus` to `feeVault` | **removed** (123) |
| 4-11, 13-19, 21-23 | | accounts and data unchanged |

21 opcodes remain: 0, 2, 4..19, 21, 22, 23.

### Instructions (satellites)

- OracleAdapter: ops 0 `InitAdapter` and 1 `Crank` unchanged in accounts and data (the cfg account must now be 312 B
  and the market 368 B). Ops 2 `InitEwma`, 3 `PushEwmaMark`, 4 `BurnAdmin` were "always 102" and are now removed (123).
- OracleAmmMatcher (vs 217e27a): ops 0 `InitOracleAmm` and 2 `Quote` unchanged in accounts, data and quoting math
  (the whole diff is the layout shift and the deleted ops). Ops 1 `UpdateOracleAmm`, 3 `BurnAmmOwner` removed (123).
- RewardModule, Matcher (PropAMM), LimitMatcher: no source change.
- EwmaOracle: `irrecFeeBps` formula follows S2.

### Errors and events

- `PErr` numbering unchanged (100..131). Behavioural changes:
  - removed ops return 123 instead of 102;
  - `Liquidate` mode 0 with `shortfall == 0` returns 103;
  - `CreateMarket` with `minMm == 0` returns 103;
  - `UpdateOracle` on a funding-on market re-runs `checkFundingCfg` (103 if it fails);
  - `WithdrawInsurance` 118 only for `adl != ADL_ONE` (the `insFronted > 0` cause is gone);
  - `DepositInsurance` no longer fails 119 for an outstanding front.
- OracleAdapter `OErr` 306 / 307 / 308 (ewma*) removed. PercolatorVault `VErr.paused` (500) removed.
- Events: tag 8 `sweepSurplus` removed; the others keep their tags and fields. The `liquidate` event's `shortfall` is
  now always the full bad debt (there is no fronted part any more).

### Is an in-place upgrade safe? No.

`checkOwnedMagic` requires `dataLen == exactLen`. With v2 code at `EUj4Jj8S…`:

- The DEX `6ogqEo6q…` is 208 B and v2 wants 128 B, so every instruction that takes the dex fails
  `InvalidAccountData`. That is every money path: `WithdrawCollateral`, `WithdrawInsurance`, `Trade`, `RefreshLeg`,
  `Liquidate`, `ForceClosePair`, `ResolveMarket`, `ClaimResolved`, `ClaimReward`.
- Both markets are 416 B and v2 wants 368 B: same result.
- Adapter cfgs (352 vs 312): no oracle cranks. AMM ctx (1744 vs 1712): no AMM fills. The reward module rejects the
  old Dex / Market sizes.
- There is no migration instruction, and the program cannot resize accounts.

Result: the USDC in the DEX vault PDA (our five prizes and every third party's capital) would be unreachable for as
long as v2 code sits at those ids. A rollback to the e3e534d binaries with the upgrade key would restore access
(account data would not be touched), so the freeze is reversible, but it strands third-party funds meanwhile, which
the standing rule forbids.

Note for the user: `Percolator/Verify/MainnetFacts.lean` pins the **current** mainnet program ids, DEX, markets and
prize accounts together with the **v2** ELF hashes (`MAINNET_PERCOLATOR_ELF_SHA256 := V2_…`). Read literally, that
describes an in-place upgrade. After a deployment to new ids those constants (and `mainnet_bounty_not_claimable`,
which names the r4 prize accounts) have to be re-pointed; that is program-repo work.

## 2. Semantics

### S1(a) bankruptcy-only ADL

- `Liquidate`: `require (mode == 1 || shortfall > 0)`. Mode 0 (pure ADL) is only for a bankrupt leg. A solvent
  below-MM leg can only be taken over: mode 1 (9+ accounts, a liquidator portfolio that passes IM afterwards) or
  `PercolatorVault::VaultTakeoverLiquidate`.
- `minMm > 0` is mandatory at `CreateMarket` (the "plus either way" item of the bug note).
- **Dust pin: fixed.** The writers of `adlLong` / `adlShort` in v2 are `CreateMarket` (ADL_ONE), the `Trade` paths
  (re-derive, unchanged), `Liquidate` mode 0, `ClearDeadLeg` (needs side OI 0) and `ForceClosePair` (wind-down only).
  The one that could take a healthy ACTIVE market off ADL_ONE was a mode-0 liquidation, and that now needs
  `shortfall > 0`. Upstream states this as `ChainMktNoBankruptcyNoAdl`; the LiteSVM suite has regressions for it.
- **`WithdrawInsurance` still gates on `adlLong == adlShort == ADL_ONE`** when the market is not empty (fix (b) was
  not taken), plus the 160-slot cooldown. A *genuine* bankruptcy liquidated in mode 0 still pins insurance LPs with
  118 until the haircut side is healed or the market is empty. The heal is the same as today
  (`src/lean/adl-heal.ts`; the `Trade` rounding it relies on is unchanged).
- What a deliberate pin costs now (read from `settleFirewallLoss`, `syncLegMargins` and `computeMarginWithFloor`;
  not reproduced on a cluster): the attacker needs its own leg to reach `loss > posPnl + freeCapital + lockedMm`
  with nobody taking it over first. A loss is taken from posPnl, then free capital, then the leg's `lockedMm`;
  `lockedMm` is only topped up from free capital; MM for any open leg is `max(requirement, minMm)`.
  - By price: on our params (IM 10%, MM 6%) the leg needs an adverse move of about 10% from an IM-margined entry
    while no mode-1 liquidator acts. If the attacker is its own counterparty the loss is its own gain, so the cost is
    fees plus waiting. **A working mode-1 takeover liquidator is now the defence against the pin.**
  - By rounding: a 1-unit leg still loses at least 1 atom per adverse-tick refresh (ceil), but it holds
    `lockedMm >= minMm`, so it takes about `minMm` refresh transactions. `minMm = 1` would make that 2 transactions;
    `minMm = 1_000_000` ($1) makes it about 10^6, and the leg is open to a mode-1 takeover the whole time.
    **Recommend `minMm >= 1_000_000`.**

### S2 4-bucket fee split

- Buckets: `C` (portfolio capital), `I` (per-market insurance), `R` (per-market realized pool), `F` (per-market
  `rewardAccrued`). Conservation is `V = C + I + R + F`; `totalSurplus` (`S`) no longer exists.
- `creditTradeFee`: `floor(fee * rewardBps / 10000)` goes to that market's `rewardAccrued`, the rest to that market's
  `insurance`, **whether or not funding is on**. Nothing goes to the DEX. `rewardBps` is per market and immutable.
- `feeVault`, `createFee` and `SweepSurplus` are deleted. Dust left in `realizedPool` when `totalPosPnl == 0` goes to
  insurance (LP shares exist, or there is no reward recipient) or to `rewardAccrued`. Orphan insurance of a RESOLVED
  market with zero LP shares goes to `rewardAccrued` when a recipient exists.
- Funding guard: `irrecFeeBps = floor(tradeFeeBps * rewardBps / 10000)`. The reward share is now the irrecoverable
  budget ("assume a competitive auction"). Required when `fundingCfg != 0`: `tradeFeeBps <= 1000`,
  `rewardBps <= 10000`, `maxMoveBps <= 1500`, `irrecFeeBps > 0`, `1 <= maxFund8hBps <= MAX_FUND_8H_BPS`,
  `decaySlots >= 1`, `baseIntE6 <= maxFund8hBps * 100`, the deadband bound,
  `maxFund8hBps * decaySlots <= irrecFeeBps * 72000` and `maxMoveBps * decaySlots <= irrecFeeBps * 72000`.
  It is checked at `CreateMarket` **and on every `UpdateOracle`**.
- Consequences for our parameters (tradeFee 2, maxMove 100):

| rewardBps | funding | result on v2 |
|---|---|---|
| 10000 | 100/500/100/1440 (the live r4 combination) | irrec 2, budget 144000, 100 x 1440 = 144000: **accepted** (e3e534d rejects it). Insurance earns no fees. |
| 5000 | maxFund 100, decay 1440 | irrec 1, budget 72000: rejected |
| 5000 | maxFund 100, decay <= 720 | accepted |
| 0 | any non-zero | rejected |
| any | off (`fundingCfg = 0`) | accepted; no guard |

- The competitive-auction assumption makes the reward bidder keeper load-bearing for funding-on markets.

### Fronting and insurance draw

- Removed entirely. `realizeWinnerPnl` pays a winner only from `R_m`: 1:1 when `R_m >= P+_m`, otherwise the PnL stays
  pending on the leg until losers settle. In `deficitMode` it is escrowed until all `rawBasis == 0` and then paid
  pro-rata `floor(p * R / P+)`.
- `writeOffShortfall` latches `deficitMode = 1` for any bad debt. Bad debt is socialised by ADL and the pro-rata
  haircut only. README promise 11: "insurance never absorbs bad debt".
- So on v2 an insurance receipt is a fee-earning deposit that market moves cannot reduce. A prize held as insurance
  is at risk only through a program bug, exactly as on r4 today (`maxFrontBps = 0`). The "insurance at risk" property
  that round 5 was built to add does not exist in v2.
- `lastRampSlot` remains but only pauses AMM quoting: 150 slots after a saturated oracle step or a bankruptcy. The
  saturation threshold is `diff >= maxAllowed / 2` in both versions.

### Reward module, oracle adapter, AMM matcher

- RewardModule: logic unchanged. It can additionally receive resolved dust and orphan insurance through
  `rewardAccrued`.
- OracleAdapter: dead admin and EWMA-push ops deleted, `lastEwmaSlot` dropped; `Crank` logic otherwise unchanged.
- OracleAmmMatcher: no quoting change vs 217e27a. `isRamping` is still set by core when the market is in the ramp
  cooldown or `adl < ADL_ONE`.
- PropAMM `matcher.so`: byte-identical to the build we already have.

## 3. Build and tests

- Tree: `/home/ubuntu/build-tree/v2-74d0e1b/percolator-lean` (fresh clone from GitHub at 74d0e1b) with the sibling
  `/home/ubuntu/build-tree/v2-74d0e1b/lean-svm` at `2ce8b6e` (lean-svm main on 2026-12-04). The build script pins no
  lean-svm revision; it only requires a current sibling `../lean-svm`, so the hashes below belong to that pair.
  Lean `v4.36.0`. The shared `build-tree/lean-svm` (8abb4ca) and `build-tree/percolator-lean` (217e27a) were not
  touched.
- All production binaries passed `lean-svm build --certify`.

| binary | sha256 | size | equals upstream `MainnetFacts.lean` constant |
|---|---|---|---|
| `percolator.so` | `0cc3ddc029de71dea028f733ee95591cf7ce6360c94754adfc85d387443fd140` | 100608 | yes |
| `oracle_adapter.so` | `35f113b5ccf7e35cdbf81426c3190a08e5c21789296db2e8a4dc0250883a32a8` | 18656 | yes |
| `reward_module.so` | `cab282b0d02715d2c4770d4584af9ff95c7898d35ab9a9f596677a8eb229c888` | 21856 | yes |
| `oracle_amm_matcher.so` | `98f73507a0fae358eb8676c8d4784cbcacdf2b34ebcec516df69b50e32a3cf77` | 23672 | yes |
| `percolator_vault.so` | `65da374f1ccdc33a5937b13d9697b6c211289d9d746135a310e1d8a9956fd956` | 29640 | yes |
| `matcher.so` | `ca9ca4fe52ceddffc538b23f62b3eb21a534c7437d520d8a6672795f93db069e` | 6416 | yes (also identical to the 217e27a-era build) |
| `limit_matcher.so` | `c53875352ae7e39c9c43787af122b59bb695b7290fdb25ef6ddee29325a7a0e5` | 14832 | yes |
| `ewma_oracle.so` | `387778c9208b36104c9885489c03be2fac1537e763ae1ed88384d307b775e5df` | 22032 | yes |
| `evil_matcher.so` (test only) | `6472f95e07ef38bbb9d61bd2acd2642f7ed8d7f98cb0edce7b7e70a919498b15` | 1584 | not pinned |

Test suite (the repo's own `scripts/build-and-test.sh`, unmodified, in that tree):

- Step 1, `lake build` (full proof suite): completed, 143 jobs; `HygieneCheck` reports "3058 theorems under
  `Percolator.Verify.`: 0 unconstrained existentials, strictly [propext, Classical.choice, Quot.sound]".
- Step 2, all nine `.so`: same hashes as the table (built three times, identical each time).
- Step 3, LiteSVM runner: **all 17 suites passed** (exit 0), including the S1(a) regressions (mode 0 on a solvent leg
  -> 103, takeover keeps adl at ADL_ONE, `minMm == 0` -> 103) and the S2 reward / insurance split.
- `cargo test --manifest-path svm-runner/Cargo.toml --release`: 42 passed, 0 failed.
- One setup note: the first run of step 3 stopped because the runner reads `../lean-svm/build/noop.so`, which the
  percolator script does not build. It comes from lean-svm's own build (`lake exe lean-svm build Examples.Noop
  Examples.Noop.entrypoint -o build/noop.so`); after building it in the sibling clone the script ran clean.

## 4. Client impact (plan only; nothing ported)

The old markets must stay readable and operable for the unwind, so the client needs **both** ABIs. All changed
account sizes are disjoint (Dex 208 / 128, Market 416 / 368, adapter 352 / 312, AMM ctx 1744 or 1584 / 1712), so
parsers can pick the layout from the data length. Instruction builders need an explicit ABI argument (or the
manifest's `commit`).

`src/lean`:

| module | change |
|---|---|
| `constants.ts` | v2 sizes and `DexOff` / `MktOff` / `AdapterOff` / `AmmOff` tables next to the e3e534d ones; `IX` without 1, 3, 20; event tag 8; adapter / AMM op lists; vault size 264 if used |
| `parsers.ts` | `accountKind` (size dispatch), `parseDex` (no feeVault / createFee / totalSurplus), `parseMarket` (no maxFrontBps / maxInsDrawBps / insFronted), `parseAdapterConfig`, `parseOracleAmmCtx` (plus a `"v2"` rev that quotes like 217e27a), `checkDexInvariants` (`V = C + I + R + F`) |
| `instructions.ts` | `initDex` (6 accounts, 12 B); `createMarket` (5 accounts, new field order, `minMm > 0` guard, reward block required for fundingCfg); `packFundingCfg` guard (`irrec = tradeFee * rewardBps / 1e4`); on v2 refuse `updateCreateFee`, `transferMarketAdmin`, `burnMarketAdmin`, `rotateOracleAuth`, `sweepSurplus`, `adapterInitEwma`, `adapterPushEwmaMark`, `oracleAmmUpdate`, `oracleAmmBurnOwner`; account sizes used by `adapterInit` / `oracleAmmInit` callers |
| `discover.ts` | `dataSize` filters for every changed size, and every pubkey `memcmp` offset taken from `MktOff` / `AmmOff` / `AdapterOff` (they all shift) |
| `liquidator.ts` | `simLiquidate`: drop the insFronted write-off, mode 0 only when `shortfall > 0`; `decideLiquidation`: solvent leg -> mode 1 takeover or skip (the mode-0 `solventPolicy` branch is dead on v2). The `dust` skip in the takeover branch must go on v2: a skipped under-margined dust leg is exactly what runs on to bankruptcy and the pin (with `minMm` set, a dust leg carries at least `minMm` of margin, so taking it over is paid). Mode 1 requires the liquidator's leg to be flat or on the **same side** as the victim, so one liquidator portfolio cannot serve both sides of a market: use two (one per side) and net them afterwards. Market-field offsets used directly |
| `bundle.ts` | drop `insFronted` / `maxFrontBps` reads |
| `prize-monitor.ts` | sizes and direct `MktOff` offsets, 4-bucket invariant, no surplus |
| `pyth-keeper.ts` | adapter cfg size and parse |
| `events.ts` | drop `sweepSurplus`; liquidation shortfall meaning |
| `adl-heal.ts` | math still valid (post-bankruptcy heal); comments only |
| `refresh.ts`, `oracle-clamp.ts`, `reward-module.ts`, `quote-keeper.ts`, `quote-trigger.ts`, `feed-keeper.ts`, `pyth.ts`, `pyth-stream.ts`, `spot-source.ts`, `spend-budget.ts`, `cluster.ts`, `mask.ts` | no ABI of their own; they work once `parseMarket` / `parseDex` are layout-aware (re-test) |

Scripts and keepers:

| script | impact |
|---|---|
| `_lean-r4-crank.ts` (adapter crank), `src/lean/pyth-keeper.ts` (Pyth pusher) | adapter `Crank` ix unchanged; need the v2 manifest and the 312 B cfg parse |
| `_lean-quote-keeper.ts` (PropAMM) | matcher binary unchanged; only market parsing. A PropAMM ctx for the new core program must be new |
| `_lean-liquidator.ts`, `lean-liquidator-start.sh` | **behaviour change**: must run with a funded liquidator portfolio (mode 1). Without it we cannot liquidate solvent under-margined legs at all, and they run into bankruptcy, ADL and the insurance pin. Choose: own portfolio (takes inventory) or a PercolatorVault liquidation vault |
| `_lean-reward-bidder.ts` | RewardModule ABI unchanged; reads `rewardAccrued` via the parser; new cfg addresses from the manifest |
| `lean-mainnet-r5-fronting.ts` | obsolete for v2 (no fronting). Its old-side steps (heal -> WithdrawInsurance -> close -> withdraw) are reused; the new side becomes a v2 runbook on new program ids. Its "admin ops simulate 102" checks become 123 and the zero-admin-bytes checks disappear |
| `_lean-oi-monitor.ts`, `lean-mainnet-verify.ts`, `lean-bounty-validate.ts`, `lean-survey.ts` | sizes, invariants, removed fields (`insFronted`, `totalSurplus`, `feeVault`, `createFee`) |
| `tests/lean/*` | layout fixtures and liquidator simulation tests |

Reference counts in `scripts/`: `maxInsDrawBps` 43 files, `feeVault` 46, `createFee` 40, `MARKET_SIZE` 47,
`DEX_SIZE` 37, `totalSurplus` 25. Most are historical one-off scripts that can stay on the old ABI.

Effort estimate: dual-ABI constants / parsers / instructions / discover with unit tests about 1 day; liquidator about
0.5 day; v2 runbook, devnet mirror and proof scripts 1 to 1.5 days; devnet rehearsal and keeper soak 0.5 to 1 day.
Roughly 3 to 4 working days.

## 5. Recommended mainnet path (never strands funds)

**Decision needed first (user): fronting or v2.** Recommendation: do not run the r5 fronting migration on mainnet
now. It would be discarded at the v2 move, it keeps the dust pin, and upstream's proof suite covers v2 only. If the
"insurance at risk" property is still wanted, it has to come back in the program.

Recommended: **v2 on new program ids; the old programs stay deployed and untouched.**

1. Devnet rehearsal (below) on fresh program ids.
2. Mainnet: deploy the four v2 programs (percolator, oracle_adapter, reward_module, oracle_amm_matcher) to **new**
   program ids, upgrade authority = the existing upgrade key. Verify the on-chain sha256 against the table above.
3. `InitDex` (new DEX and vault PDA). Per market: adapter cfg (312 B, Pyth, same feeds), RewardCfg, and
   `CreateMarket` with `oracleAuth` = the adapter PDA from birth, `minMm >= 1_000_000`, and the fee / funding choice
   from section 2. Then one OracleAmm ctx (1712 B) and the prize portfolios. Start keepers on the v2 manifest,
   including a mode-1 liquidator.
4. Fund the v2 prizes. Preferred: from wallet USDC first, so both sets exist for a while and the old unwind is not
   under time pressure. Otherwise move prize by prize.
5. Unwind round 4 on the **old** programs in the order already rehearsed in
   `lean-devnet/upgrade-proof/r5-fronting/`: heal the dust pin -> `WithdrawInsurance` (same transaction) -> close our
   own legs -> withdraw collateral. Legs that face third parties stay open with margin (BTC long 818, ETH short
   99999 on 2026-12-04).
6. End state of the old deployment. Keep the old cranks running until an announced end date (they cost SOL every
   day and our userCross margin stays locked meanwhile). After that date stop cranking; once the oracle is older than
   `maxStaleness` anyone can run `StartWindDown`, then after `exitWindow` `ForceClosePair` for every pair,
   `ClearDeadLeg` for raw basis left on a side whose OI is 0, `ResolveMarket`, `ClaimResolved`. We then withdraw the
   remaining userCross margin; third parties can withdraw whenever they like because the old programs stay deployed.
   Never upgrade or close the old program ids while third-party accounts hold funds.

Open risk in step 5: the "unhealable" pin variant (exact integer raw / oi ratio; known from source only). If the heal
planner reports `healable: false`, the only exit on the adminless e3e534d market is the empty-market bypass: stop
cranking, wait `maxStaleness` (9000 slots, about 1 h), `StartWindDown`, wait `exitWindow`, `ForceClosePair` every
pair, then `WithdrawInsurance` on the empty market. The adapter crank is permissionless, so someone could keep the
oracle fresh to block that, paying for every crank indefinitely. There is no other escape without a program change
on the old ABI. The 2026-12-04 mainnet dry run (`r5-fronting/6-mainnet-dry-2026-12-04.txt`) found both healable:
BTC with 18 qty-1 closes, ETH with "open 2, then 2 qty-1 closes", each simulated together with `WithdrawInsurance`.

Alternatives considered:

- In-place upgrade: rejected (section 1).
- In-place upgrade after emptying the old DEX: third-party portfolios hold capital we cannot move; rejected.
- r5 fronting on e3e534d and no v2: possible, but it keeps the dust pin and the S2 fee issues open and diverges from
  upstream.

### What the devnet proof must show

1. The deployed v2 binaries on devnet have the sha256 values above.
2. A mirror of today's mainnet state on the old programs **in the pinned state** (118 on both markets), and the
   unwind from it: heal -> withdraw insurance -> close -> withdraw, every atom accounted for.
3. Negative control on a throwaway mirror: v2 code at an old program id makes the old DEX's `WithdrawCollateral` and
   `WithdrawInsurance` fail `InvalidAccountData`, and rolling back restores them. This documents why in-place is out.
4. v2 lifecycle on new ids: `InitDex`, `CreateMarket` (and `minMm = 0` -> 103), first real-Pyth adapter crank, AMM
   fill, exact fee split into `insurance` / `rewardAccrued`, and `V == SPL balance == C + I + R + F` after every step.
5. S1(a): mode 0 on a solvent under-margined leg -> 103; mode 1 takeover succeeds with adl unchanged; a real
   bankruptcy in mode 0 -> ADL with the insurance balance unchanged, `WithdrawInsurance` 118, heal, then the
   withdrawal succeeds.
6. Dust bleed (original bug 1): a 1-unit leg at the chosen `minMm` cannot be cheaply refreshed into a mode-0
   bankruptcy; show the per-refresh loss, the takeover by the mode-1 keeper, and adl staying at ADL_ONE.
7. Wind-down fallback on the pinned e3e534d mirror: stop the crank, `StartWindDown`, `ForceClosePair`, `ClearDeadLeg`,
   then `WithdrawInsurance` on the empty market, `ResolveMarket`, `ClaimResolved`, everyone withdraws.
8. S2: funding-on markets accepted / rejected per the table in section 2, `UpdateOracle` keeps working on the
   accepted one, and removed ops (core 1, 3, 20; adapter 2-4; AMM 1, 3) return 123.
9. Reward epoch end to end (start, bid, settle, claim) with the bidder keeper; liquidator, crank and quote keepers
   and the monitors running against the v2 manifest.
10. Full exit from v2: close every position, withdraw all insurance and collateral, vault back to zero. This is the
   no-strand proof for the new deployment.
