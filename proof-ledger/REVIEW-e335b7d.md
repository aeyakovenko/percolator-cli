# Proof-ledger re-review: e335b7d (#175/#177/#182 integration) and 925b9f7 (Swap #19)

Date 2026-12-15. Read-only; statements were read, not rebuilt. The section-context fingerprints are in place (REVIEW-ctx.md).

```
LEDGER 925b9f7: 493 same, 0 changed, 0 missing-unreviewed, 257 replaced-ok, 10 replaced-WEAKER
```

## e335b7d: 19 buffer-shortfall rows, plus the takeover row

### What changed (full statements)

- **Leg pin (#182, per transaction).**
  - `liq_commit_effect`, `clearDeadLeg_commit_effect`, `LiquidateStep` and `.clearDeadLeg` now carry `(pV.legs legIdx).marketId = m.marketId`. This fixes the per-transaction part of #182.
  - Every Op 10/11/12/13/23 commit effect also gains a credit-conservation conjunct: the sum of `capital + totalLockedMm` over the touched portfolio(s), plus the Dex `totalCapital`, is unchanged.
  - Trade and op23 also gain `pflLKey ≠ pflSKey` / `takerKey ≠ lpKey`. These conjuncts make the statements STRONGER.
- **Single-DEX premise (#175).**
  - `TierAInv.singleDex` is gone. `dexBacked` and `mktGlobal` are now scoped to `dexKey`, and the `admin` step's single-DEX post-premise was dropped.
  - Not changed: `DexHasVaultSpl`, `TradeDexHasVaultSpl` and `hVaultSpl` still say that **every** DEX owned by the program id has a classic-SPL vault.
  - Where they are still required:
    - `CompiledCore21TaggedStep.op6/7/8/9/24/25/12` (AbstractBufferShortfallSteps.lean:85-135);
    - `compiled_takeover_counter_frame` (AbstractBufferShortfall.lean:150);
    - `liq_commit_effect` (`hVaultSpl`).
  - A permissionless Token-2022 `InitDex` still falsifies them.
- **Per-portfolio capital (#177).** `TierAInv.dexBacked` now includes `PortfolioCapConserved`, i.e. the sum over portfolios equals `d.totalCapital` (AbstractCore21CapHelpers.lean:18). The step relations constrain only the pairwise sum of the touched portfolios.
  - Ruled out now: crediting one portfolio from nothing.
  - Still allowed at Layer 2: a zero-sum transfer between the two trade counterparties.
  - This does not affect any ledger verdict, because the compiled per-portfolio `TypedPortfolioSums*` theorems are unchanged.
- **Trace provenance (#182 items 2/3).** `AbstractBufferShortfallProv.StepShortfallProvenance` is unchanged apart from adding the marketId conjunct. For Op 12 mode 0 / Op 13 it still states `sf = 0 ∨ ∃ kP p legIdx, w.portfolios kP = some p ∧ (p.legs legIdx).marketId = m.marketId ∧ SettlementExact …`. That is *any* portfolio, not this step's victim, and the `sf = 0` escape remains.

### Verdicts

| row | verdict | gap |
|---|---|---|
| `compiled_clearDeadLeg_charge_effect`, `clearDeadLeg_charge_effect` | **EQUIVALENT** (was WEAKER) | none. Op 13 carries no vault premise, and the leg is pinned by marketId; this relies on the program invariant of one leg per marketId, which matches findLegLoop |
| `compiled_liquidation_charge_effect`, `transaction_settlement_origin` | WEAKER | leg fixed; `hVaultSpl` remains (#175 residual) |
| `CompiledBufferStep.extract`, `.event_spec`, `CompiledBufferTrace.provenance`, `buffer_shortfall_trace_conservation` | WEAKER | #182 items 2/3 plus the #175 residual on trace steps |
| `compiled_takeover_counter_frame`, `nonbankrupt_ops_never_charge_buffer`, `compiled_deposit/withdrawBuffer_counter_frame` | WEAKER | #175 residual only |
| the refresh/trade/matcher frames and counter helpers (the other 9 of the 19) | EQUIVALENT / SUBSUMED-HELPER | re-pinned; the new conjuncts are stronger |

## 925b9f7: three moved headlines, all EQUIVALENT

All explicit hypotheses were bundled verbatim into `abbrev`s, and the genesis premises are `include`d section variables.

- **`ins_delayed_exit_from_genesis_other_users` / `buf_delayed_exit_from_genesis_other_users`.** The hypotheses are now `PoolGenesisHyps` and the conclusion is `PoolGenesisPost`. `poolCashOff 0/1` equals `MktOff.insurance/buffer`.
- **`dispatch_oracleAmm_close_short_mode4_exists`.** The hypotheses are now `CloseShortHyps` and the conclusion is `CloseShortPost`. `dispatchOfferCore … 4 1` unfolds to the old `tradeNettedCore f.dData mCore f.takerData f.lpData`.

## Comment drafts (not posted)

**#182** (closed by e335b7d): the per-transaction leg pin is fixed (`(pV.legs legIdx).marketId = m.marketId` in `liq_commit_effect` / `clearDeadLeg_commit_effect`). Items 2 and 3 are still open at 925b9f7:

- `AbstractBufferShortfallProv.StepShortfallProvenance` (the trace provenance) still says `sf = 0 ∨ ∃ kP p legIdx, w.portfolios kP = some p ∧ … ∧ SettlementExact …`. That allows any portfolio in the pre-state, not this step's victim, and keeps the `sf = 0` escape.
- Close by carrying the step's victim key (`kP = vicKey` / `pflKey` from the tagged step) and dropping the escape for the step's own market.

**#175** (closed by e335b7d): the single-DEX part is fixed, but the Token-2022 half is still open.

- `DexHasVaultSpl` / `TradeDexHasVaultSpl` / `hVaultSpl` require *every* DEX on the program id to have a classic-SPL vault. They are premises of `CompiledCore21TaggedStep.op6/7/8/9/24/25/12`, `compiled_takeover_counter_frame` and `liq_commit_effect`, so one permissionless Token-2022 `InitDex` still voids the takeover frame, the Op 24/25 frames and the shortfall trace.
- Close by scoping the premise to `dexKey`'s vault, as 1fe22d9's `w.Inv c` was.
