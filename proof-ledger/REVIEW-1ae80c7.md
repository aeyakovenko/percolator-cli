# Proof-ledger review: 3253253 → 1ae80c7 (lean-svm be6aa01, unchanged)

One upstream commit, **1ae80c7** "Generalize VaultClockReady & MarketSpotReady for live Pyth V2 expo/pinFid and active-flat legs (Closes #246)" (#246 CLOSED 12-20 00:31Z).
**Only Verify and docs changed** (`PromiseVaultPayFwd` 10,106 → 10,551 lines, `PromiseVaultDelayedExitFwd` −11; no `lake-manifest` diff), so **every ELF is unchanged**. Added lines contain no `sorry` / `axiom` / `native_decide` / `opaque` / `variable`.
Verify LOC **59,084 → 59,518 (+434)** (soft cap 40K). Method: read-only `git show` / `git diff`, a statement diff, the checker and `audit_surface.py`. **Nothing compiled here; compile-gated on proofs-1ae80c7.**

```
LEDGER 1ae80c7 before: 19 same, 0 changed, 7 missing-unreviewed, 212 ok, 522 WEAKER   (vault exit pins stale: VaultClockReady/MarketSpotReady tdeps)
LEDGER 1ae80c7 after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (7 vault exit rows re-pinned + of_idle_flat + flat witness)
AUDIT  1ae80c7d be6aa017: insurance surface 5121, P1 822, 83 promises, 72 no-witness, 0 upstream Audit/ files (unchanged)
```

| Q | Answer |
|---|---|
| 1 #246 | **Met: the done-criterion, both halves (§1).** `pythScaleOk` (:1368) matches `parseOracleFeed`'s Pyth V2 arithmetic exactly, and `pinFid` is modelled. Both witnesses pass every premise of `withdrawVault_cpi_settled` concretely. No sidestep and no vacuity found |
| 2 CL/SB | **Still excluded.** The ACTIVE arm requires `feedType = FEED_PYTH_V2`. The docs say "Pyth V2" but never name Chainlink or Switchboard, so this is documented only implicitly. r16 uses only Pyth V2, so the live config is covered |
| 3 #242 | **The clock residual is closed.** `withdrawVault_zero_{verified,refines,checked}` (:6859/6883/6901) and `full_zero_{validates,settled,checked}` (:7134/7160/7271) now take `VaultClockReady`. `time` survives only in the private `*_of_time` helpers (:269, :6936). `full_zero_*` moved from `Prefix 11` to `Prefix (11+m)`, which is the same at m = 0. **There is still no full-burn witness**, and none for pay = 0 either |
| 4 ledger | The settled / checked / delayed statements are byte-identical; their fingerprints moved only through the `VaultClockReady` / `MarketSpotReady` dependencies. Old `idle` implies new `idle` (`of_idle` is kept), and the old expo-0 unpinned arm implies `pythScaleOk` plus the pin check, so the family is equal-or-stronger. 7 rows re-pinned. **None restored** (§2) |
| 5 ELF | Unchanged: no `.lean` file outside `Verify/` was touched, and the manifest is unchanged |

## 1. #246 audit (PromiseVaultPayFwd.lean @1ae80c7)
- **Scaling (vs OracleAdapter.lean:352-461).**
  - Negative expo: `negExp ≤ 18`. At 6 the value is unchanged. Above 6: price `/ 10^(n−6)`, conf ceiling (+1 on a remainder, as `scaleU64ToE6Ceil`). Below 6: multiply with a `res / mult = val` check on both price and conf. Then `0 < feedP ≤ MAX_PRICE`.
  - Positive expo: `≤ 6`, multiplier `10^(e+6)`, the price fit / > 0 / ≤ MAX check, and `rawConf = 0 ∨ fit`. This is verbatim.
  - The pin is `flags&1 ≠ 0 → feed.feedId = slot.feedId`, which is the call site's `(flags &&& 1) != 0` as `pinFid` (PercolatorVault.lean:825). Freshness is required because `allowStale` is false. The old arm (expo 0, unpinned) is a special case of the new one.
- **Open witness (:10223), m = 1, statement-exposed.** The vault key is non-zero; leg 0 is active, LONG, `rawBasis` 1e6, `lastRefreshSlot = c.slot`; the AMM slot has **`flags&1 = 1`**; the feed has **`expo = 0 − 8`**.
  - `open_spot` takes the third disjunct, using `open_mktRead`'s `status = STATUS_ACTIVE` (:9590). The status is not exposed in the statement.
  - Feed values: feed id `witnessPk 22` equals the slot's id; price 1e8 and conf 501 give feedP 1e6 and feedC ⌈5.01⌉ = 6. The bound is 6 ≤ 1e6·500/1e4 = 5e4, mark = 1e6, pay = 105,000.
- **Flat witness (:10484).** m = 0 (`openMetas.take 11`), `totalIm = 0`, leg 0 has `active = 1`, `SIDE_FLAT`, `posPnl = 25,000`, and legs 1-7 are inactive. It goes through `of_idle_flat`. `pflExitGate` takes `Or.inl`, and `CollatFreshFor` holds vacuously because there are no non-flat legs, which matches the scan's flat skip (PercolatorVault.lean:726).
- Both witnesses go through `witness_settled_of_base` (:9934), which is the `withdrawVault_cpi_settled` call with all 13 premises passed positionally. `witness_base` / `witness_ledger` are private builders of the real structures. The values match the live feeds on expo and pin; the $1 price is a fixture choice (live BTC ≈ 1e11 E6 is < MAX_PRICE).
- **Neither constructor covers `totalIm = 0` with an active non-flat leg, but that state is unreachable (modulo #245's exact-total ledger).** Every `creditLegRaw` caller leaves the leg with raw > 0: the trade requires `legCloseCap newRaw > 0` (Kernels.lean:1018), the hand-off's `sideCapAndRedU64` has red > 0, and the liquidation takeover has `rawClose > 0` (TradeAndLiqOps.lean:214/226). `debitLegRaw` and the close path flatten at 0 (Kernels.lean:883, TradeAndLiqOps.lean:423). `syncLegMargins` floors IM at `minMm` > 0 (`handleCreateMarket`, its only setter) (Kernels.lean:566-576).
## 2. Why no restore (strict rule; the a148dd5 erratum is the precedent for not restoring on unwitnessed premises)
- **5 `*_delayed_*` rows.** The matured `Or.inr` (pending/unlock) branch of `vaultWithdrawLocal_enabled_of_base` has no witness; only delay = 0 is witnessed. And the composition is vacuous for open legs:
  - This has been present since 9d8b384, so it is not a 1ae80c7 regression. `delayed_settlement_of_ledger` (:5923) and `delayed_full_settlement_of_ledger` (:8511) fix `next = advanceSlot(commitTx …) (c.slot + delay)`, with the pfl passed read-only (`TxAccMeta.mk pfl false`). `PortfolioReady` gives `lastRefreshSlot = c.slot`, but `VaultClockReady next`/`openPfl` needs it to equal `next.slot`.
  - So for delay > 0, any active non-flat leg makes the withdraw-stage premise unsatisfiable. Matured open-leg exits are therefore covered only by single-tx `settled` + `Or.inr` on a re-cranked state, and that path is unwitnessed. `certified_*` also needs `CheckedCursorRuntimeObligations`.
- **2 `*_end_to_end` rows** (instant flat, partial and full, pay 0 and > 0 in one baseline theorem). Only partial pay > 0 is witnessed. The `full_cpi_*` premises (the settled set plus `hFull` and `hLamFit`) and pay = 0 are unwitnessed. These rows are the closest to restorable. **Blockers include the full-burn and pay = 0 witnesses.**
## 3. Suggested comments / issue
**#246 (closed, ack):** 1ae80c7 reviewed at statement level (not compiled here). The done-criterion is met. `pythScaleOk` matches `parseOracleFeed`'s Pyth V2 scaling for −18 ≤ expo ≤ 6, `pinFid` = flags bit 0 is enforced, and `withdrawVault_cpi_settled_open_witness` (ACTIVE market, pinned feed id, expo −8) and `_flat_witness` (active-flat leg, totalIm = 0, posPnl > 0) instantiate settled's whole premise set. The #242 zero-payout clock is now pre-state only. Chainlink and Switchboard remain out of scope (r16 is Pyth V2 only); please say so explicitly in the README. The remaining residuals are in #NEW.

**New issue draft:** "[proof gap] 1ae80c7: queued / full vault exits unwitnessed; `delayed_settlement_of_ledger` vacuous for open legs when delay > 0"
- (a) Present since 9d8b384: both `delayed_settlement_of_ledger` and `delayed_full_settlement_of_ledger` take `next = advanceSlot(request)` with no refresh step, but `VaultClockReady next` needs `lastRefreshSlot = next.slot`, so the withdraw clause is unsatisfiable for any vault with an open leg and delay > 0. (b) There is no witness for the matured `Or.inr` branch, for `full_cpi_settled` / `full_zero_settled` (burn = shares, receipt closed, rent refunded), or for pay = 0.
- **Ask:** compose a Core leg-refresh crank (`syncLegMargins`) step between the request and the withdraw, or restrict the docstring to flat vaults. Add the three witnesses.
- **Done when** settled is instantiated on a matured queued receipt with an open leg, and full-burn settlement is instantiated for both pay > 0 and pay = 0.

Files: this review; `proof-ledger/make_replacements.py` (section "3253253..1ae80c7"); `replacements.tsv` regenerated at 1ae80c7; `audit-surface/track.tsv` +1 row.
