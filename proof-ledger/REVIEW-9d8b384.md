# Proof-ledger review: 9b54e80 → 9d8b384 (lean-svm 5430cfc, unchanged)

One upstream commit, **9d8b384** "Verify open-portfolio VaultClockReady & active-leg WithdrawVault witness" (Closes #244, #230; both now CLOSED).
**Only Verify and docs changed** (`PromiseVaultPayFwd` +3,326/−410 → 10,181 lines; no `lake-manifest` diff), so **every ELF is unchanged**. No `sorry` / `axiom` / `native_decide`.
Verify LOC **56,364 → 59,280 (+2,916)** (soft cap 40K; ~1.6K is the witness fixture). Method: read-only `git show` / `git diff`, the checker, and a read-only mainnet RPC read of the two r16 feeds. **Nothing compiled here; compile-gated on proofs-9d8b384.**

```
LEDGER 9d8b384 before: 19 same, 0 changed, 7 missing-unreviewed, 212 ok, 522 WEAKER   (vault exit pins stale: VaultClockReady tdeps, room)
LEDGER 9d8b384 after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (7 vault exit rows re-pinned + of_open + open witness)
```

| Q | Answer |
|---|---|
| 1 #244 | **Met: the letter of the ask and the done-criterion.** `VaultClockReady` (:1616) is now an inductive with `idle` (the old structure, verbatim) and `openPfl`. `of_open` (:1657) builds it from pre-state `Chain` facts only (no `SvmState` / `TxExecState`). `withdrawVault_cpi_settled_open_witness` (:10135) calls `withdrawVault_cpi_settled` with **every** premise built concretely (§1). No sidestep found. Distinct residuals (§2) go in a new issue |
| 2 #242 | **Unchanged.** `full_zero_*` / `withdrawVault_zero_*` still take the `time` withdrawClock execution, and `withdrawClock_of_ready` is still private and over `swapCpi`. There is still no full-burn witness and no delayed or `_checked` witness. The open builder now feeds `full_cpi_*` too, but that is not witnessed |
| 3 ledger | All public statements are byte-identical except `room` 1337 → 1377 on `withdrawVault_{cpi,full_cpi}_{validates,checked}`. This is benign: settled instantiates `sp := STACK_MEM_HI` (:5448). The settled / delayed family is equal-or-stronger, since `idle` is the old premise. 7 rows re-pinned. **None restored:** §2 (a)–(c) leave open legs on live markets, active-flat legs and pay = 0 uncovered vs the 1fe22d9 rows (`make_replacements.py` section "9b54e80..9d8b384") |
| 4 ELF | Unchanged: no `.lean` file outside `Verify/` was touched, and the manifest is unchanged. `VaultClockReady` is used only in `PromiseVaultPayFwd`, so no field projection elsewhere broke |

## 1. Witness audit (PromiseVaultPayFwd.lean @9d8b384, :8575-10181)
- **Chain:** `openChain` has slot 42, ts 1000 and 14 metas (m = 1, `wm.length = 12 + 2m`). The pfl has `totalIm` 1e5, capital 1e6 and `totalLockedMm` 5e4. Leg 0 is active, LONG, `rawBasis` 1e6, `lastRefreshSlot` 42, `postOracle` 1, cached/locked MM 5e4, IM 1e5, `entryK = K_ZERO = kLong`. The market is `STATUS_ACTIVE` with `lastOracleSlot` 42 and mark 1e6. The feed is Pyth V2 price 1, expo 0, conf 0, posted slot 42. The AMM ctx is bound to `matcherCtx`, with owner `allowedMatcherProg`.
- **Premises:** `open_settled_of_base` passes `en` (via `vaultWithdrawLocal_enabled_of_base`, delay 0), `posPay`, `hPayEq`, `hPartial` (1e5 < 5e5) and `open_funded`. It also passes `open_ledger`, a full `VaultCoreLedger` literal including `collatFresh := collatFresh_of_open … open_openLegs`, `pflExitGate` via `Or.inr` (totalIm ≠ 0), and real SHA-256 / Ed25519 off-curve PDAs. The remaining premises are `open_cfg` (a real `Registered` literal: Core dispatch, `covered`, the token/system exclusions, and `policy` via `token2022CpiHandler_satisfies_cpiPolicyAgave`), `member`, `open_clkReady` (`of_open`) and `hPidTok`.
- Nothing is defaulted or assumed. Every `open_*` helper is closed: its statement uses only concrete constants, no section `variable` enters it (the only `variable` is at :3482, implicit and unused), there is no `include` / `opaque` / `ofReduceBool`, and the namespace hygiene audit runs at EOF. Benign fixture choices: the owner `wm[2]` and Core `wm[10]` have empty chain accounts (Core runs via the registry), stack is `[]`, d = 0.
- **Scope:** the witness is instant (delay 0) and partial. Open-leg `delayed_*`, `_checked` and `full_*` are not instantiated.
## 2. Residuals: `of_open` is narrower than the program (PercolatorVault.lean:798-873, OracleAdapter.lean:407-461)
- **(a) Live feeds.** On a live market, `MarketSpotReady`'s `STATUS_ACTIVE` arm (:1551) requires `FEED_PYTH_V2`, **`expo = 0`**, `flags &&& 1 = 0` (feed id **not** pinned: the call site passes it as `pinFid`, and `allowStale` is hard-wired false) and `markPrice = rawPrice * 1e6`.
  - `parseOracleFeed` also accepts negative expo (`scaleU64ToE6`), positive expo ≤ 6, Chainlink and Switchboard.
  - **The live r16 BTC/ETH `PriceUpdateV2` feeds (`lean-mainnet-v13.json`, owner rec5EKMG…) both read `expo = -8` (mainnet, 12-19), and both slots of the deployed AMM ctx B6Pmn… have `flags = 1` (pinned).** So an LP exit from a vault with an open leg on an ACTIVE market of the real deployment has no forward theorem. Only winddown/resolved markets are covered.
  - The README / PROOFS wording "live `STATUS_ACTIVE` Pyth V2 aligned spot feeds" omits the expo = 0 restriction.
- **(b) Active-flat legs.** `idle` needs all 8 `active` bytes = 0, and `openPfl` needs `totalIm ≠ 0`. `freeLegIfEmpty` (Kernels.lean:450) frees a flat leg only when `posPnl = 0 ∧ lockedMm = 0`, and `scanPvPflPosPnlLoop` (PercolatorVault.lean:718) accepts active flat legs.
  - So `totalIm = 0` with an active flat leg holding unclaimed `posPnl` is reachable, because `realizeWinnerPnl` leaves `posPnl` pending until losers fund `R_m` (Kernels.lean:646-652). It is in neither constructor. #244's body named this case; its done-criterion did not.
- **(c) Zero payout.** pay = 0 still assumes the clock execution (the #242 residual).
## 3. Suggested comments / issue
**#244 (closed, ack):** 9d8b384 reviewed at statement level (not compiled here). The done-criterion is met. `VaultClockReady.of_open` is pre-state-only, and `withdrawVault_cpi_settled_open_witness` instantiates `withdrawVault_cpi_settled`'s whole premise set (VaultCoreLedger incl. CollatFreshFor via `collatFresh_of_open`, Registered, LedgerFunds, `en`, `of_open`) with an active, non-flat, fresh leg and pay > 0. Two narrowings are filed separately as #NEW.

**#230 (closed):** the original premises (`Admitted`, `CalleeFunds`, `ExitGate`, idle-only `MarketChecks`) are gone and the paying exit is now witnessed with an open leg, but only for the instant path (the matured delayed open-leg exit is not witnessed). The 7 vault exit rows stay WEAKER only for #NEW and the pay = 0 clock residual (#242).

**New issue draft:** "[proof gap] 9d8b384: open-leg vault exit covered only for unpinned Pyth V2 expo = 0 feeds and totalIm ≠ 0".
- (a) `MarketSpotReady`'s ACTIVE arm requires `FEED_PYTH_V2 ∧ expo = 0 ∧ flags&1 = 0` (unpinned feed id). Both live r16 feeds have expo = −8, and both deployed AMM slots pin the feed id (flags = 1). Also, Chainlink / Switchboard / negative-expo are accepted by `parseOracleFeed`. So a paying `WithdrawVault` with an open leg on a live market has no forward theorem.
- (b) `totalIm = 0` with an active flat leg (pending `posPnl` from `realizeWinnerPnl`, Kernels.lean:646-652, which `freeLegIfEmpty` keeps) fits neither `idle` nor `openPfl`.
- **Ask:** generalize the ACTIVE arm to `parseOracleFeed`'s accepted branches (at least negative expo and `pinFid` = flags bit 0); extend `idle` to "every active leg is flat" (posPnl fit); fix the README / PROOFS wording.
- **Done when** settled is instantiated with an ACTIVE market on a feed-id-pinned expo = −8 Pyth V2 feed, and with an active-flat leg at totalIm = 0.

Files: this review; `proof-ledger/make_replacements.py` (section "9b54e80..9d8b384"); `replacements.tsv` regenerated at 9d8b384.
