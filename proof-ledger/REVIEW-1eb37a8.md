# Proof-ledger re-review: buffer-shortfall rows at 1eb37a8 (closes #178/#179) and 9a19679

Date 2026-12-15. Read-only; statements were read, not rebuilt.

Scope: the 13 `TypedBufferShortfallAccounting` rows whose reviewed replacements changed in 1eb37a8, plus the 2 rows still marked LOST:

- `transaction_settlement_origin`
- `compiled_takeover_counter_frame`

Head moved to 9a19679 (#171 Swap #13: TypedToken2022Ops + TypedOpenStepIndexedDelta) during the review. Checked against the master `replacements.tsv`, it changes no ledger row. All 11 `TypedToken2022Ops` per-handler theorems, including the `handle*_token2022_exact` ones, moved to `AbstractToken2022VaultOps` / `AbstractToken2022OpLiqFee` with identical statements.

```
LEDGER 1eb37a8: 515 same, 0 changed, 0 missing-unreviewed, 233 replaced-ok, 12 replaced-WEAKER
LEDGER 9a19679: 515 same, 0 changed, 0 missing-unreviewed, 233 replaced-ok, 12 replaced-WEAKER
```

## What 1eb37a8 restores (verified by full statement)

- **Per-transaction charge at commitTx, Op 12.** `AbstractCoreLiqBridge.liq_commit_effect` now ends with `∃ legIdx sf, (liqIxMode ix = 1 → sf = 0) ∧ SettlementExact m pV.hdr (pV.legs legIdx) sf ∧ ChargeEffect m m' sf`. Here `pV` is the victim portfolio and `m` the liquidated market. The underlying abstract step is `LiquidateStep`, AbstractCoreTradeOps.lean.
- **Per-transaction charge at commitTx, Op 13.** `AbstractCoreOp13.clearDeadLeg_commit_effect` ends with `∃ legIdx sf, SettlementExact m p.hdr (p.legs legIdx) sf ∧ ChargeEffect m m' sf`.
- **Op 12 mode-1 takeover frame.** `AbstractBufferShortfall.compiled_takeover_counter_frame`: `handleLiquidate` with `liqIxMode ix = 1` leaves the market's buffer and `cumBadDebtPaid` unchanged at commitTx.
- **Non-bankrupt frame.** `compiled_core21_nonbankrupt_ops_never_charge_buffer` now takes the opcode/mode tag `¬ IsBankruptcyOp kind`, which is dischargeable from the instruction. The old state-pair `IsBankruptcyStep` premise is gone. The buffer conjunct is back for non-buffer-admin kinds.
- **Step-indexed trace.** `CompiledCore21ShortfallTrace` pairs every step with an actual `CompiledCore21TaggedStep c₁ c₂` and records `e = ⟨sf, m.buffer⟩` together with `StepShortfallProvenance`.
  - `compiled_core21_trace_records_events` lifts every untagged compiled trace into it.
  - The conservation theorem now states `∀ ke ∈ log, ¬ IsBankruptcyOp ke.1 → shortfall = 0`.
- **Deposit/withdraw-buffer frames (Op 24/25).** They are now stated: tag `bufferAdmin`, not bankruptcy, so `cumBadDebtPaid` is unchanged.

## Residual gaps

**(i) The leg is not pinned. No open issue covers this; see the comment draft below.**

- In both commit effects `legIdx` is existential. Nothing ties `pV.legs legIdx` to the leg on the liquidated or cleared market (no `findLegIdx … m.marketId = some legIdx` and no `leg.market = mktKey`).
- In the trace, `StepShortfallProvenance` (AbstractBufferShortfallProv.lean) is weaker still. For bankruptcy kinds it gives only `sf = 0 ∨ ∃ kP p legIdx, w.portfolios kP = some p ∧ SettlementExact m p.hdr (p.legs legIdx) sf`: *any* portfolio and *any* leg of the pre-world, not this step's victim.
- At 1fe22d9, `TransactionSettlementOrigin` pinned this transaction's `settleAndRefreshLeg` call on the `findLegLoop` leg of the market's `marketId`.

**(ii) A premise that assumes every DEX has a classic-SPL vault. Covered by #175 (open).**

- The premise appears as `DexHasVaultSpl` / `TradeDexHasVaultSpl` / `hVaultSpl`: every DEX owned by `progId` must have a classic-SPL vault.
- It is required by:
  - `compiled_takeover_counter_frame`;
  - the Op 6/7/8/9/12/24/25 constructors of `CompiledCore21TaggedStep`, so also the trace theorems and the Op 24/25 frames;
  - `liq_commit_effect`.
- Anyone can break it with a permissionless Token-2022 `InitDex`. #175 makes the same point for `TierAInv.dexBacked`.
- The 1fe22d9 premise `w.Inv c` constrained only `w.dexKey`'s vault.

## Row verdicts (pinned in replacements.tsv)

| row | replacement(s) | verdict | why |
|---|---|---|---|
| `compiled_liquidation_charge_effect` | `liq_commit_effect` | WEAKER | (i) + (ii) |
| `compiled_clearDeadLeg_charge_effect`, `clearDeadLeg_charge_effect` | `clearDeadLeg_commit_effect` | WEAKER | (i) |
| `transaction_settlement_origin` (was LOST) | both commit effects | WEAKER | (i) |
| `CompiledBufferStep.extract`, `.event_spec`, `CompiledBufferTrace.provenance` | `compiled_core21_trace_records_events`, `abstractCore21TaggedStep_shortfall` | WEAKER | 1-to-1 extraction restored; provenance has gap (i); trace steps have gap (ii) |
| `buffer_shortfall_trace_conservation` | `compiled_core21_buffer_shortfall_trace_conservation` | WEAKER | as above |
| `compiled_takeover_counter_frame` (was LOST) | `AbstractBufferShortfall.compiled_takeover_counter_frame` | WEAKER | (ii) only |
| `nonbankrupt_ops_never_charge_buffer` | `compiled_core21_nonbankrupt_ops_never_charge_buffer` + `*_commit_effect` | WEAKER | refresh/trade/op23 EQUIVALENT; mode-1 branch has gap (ii) |
| `compiled_depositBuffer/withdrawBuffer_counter_frame` | `compiled_core21_nonbankrupt_ops_never_charge_buffer` (op24/op25) | WEAKER | (ii) only. At 0babd6a these rows were EQUIVALENT under the same `hVaultSpl` premise; they are re-rated here for consistency with the rule below. |
| `CompiledBufferTrace.counterTrace`, `counterTrace_modular`, `counter_certificate_trace_conservation` | trace conservation theorem | SUBSUMED-HELPER | modular counter is a conjunct |

Rule applied: a premise that an adversarial third party can falsify in a real deployment makes a row WEAKER. The `hVaultSpl` family is such a premise (one permissionless Token-2022 `InitDex`). Four of the 12 WEAKER rows (takeover, nonbankrupt, Op 24/25 frames) carry gap (ii) and nothing else, so they turn green once #175 is fixed. The other eight carry gap (i).

## Comment draft for #178 (not posted)

> Re-checked at 1eb37a8 (and 9a19679) by full statement. Most of #178 is restored: the commitTx charge for Op 12 mode 0 and Op 13 is now `SettlementExact … ∧ ChargeEffect`, mode 1 gives `sf = 0`, and the trace is step-indexed with non-bankrupt steps recording 0.
>
> One residual keeps the provenance weaker than 1fe22d9: **the leg is not pinned.**
>
> - `AbstractCoreLiqBridge.liq_commit_effect`, `AbstractCoreOp13.clearDeadLeg_commit_effect` and the `LiquidateStep` / `.clearDeadLeg` steps state `∃ legIdx sf, SettlementExact m pV.hdr (pV.legs legIdx) sf ∧ ChargeEffect m m' sf`. `legIdx` can be any of the victim's 8 legs. Nothing says `(pV.legs legIdx)` is the leg on market `m` (no `findLegIdx pV (m.marketId) = some legIdx`, no `.market = mktKey`).
> - `SettlementExact m H L sf` mixes market `m`'s `k` with leg `L`'s `entryK`/`rawBasis`. A cross-margined victim (long BTC + short ETH) can therefore satisfy it through the other market's leg. Both a larger charge and a zero charge (a flat or winning leg gives `sf = 0`) are consistent with the statement, while the bankrupt leg's genuine shortfall is positive.
> - In the trace, `AbstractBufferShortfallProv.StepShortfallProvenance` is looser still. For Op 12 mode 0 / Op 13 it gives `sf = 0 ∨ ∃ kP p legIdx, w.portfolios kP = some p ∧ SettlementExact m p.hdr (p.legs legIdx) sf`, where the portfolio is *any* portfolio in the pre-world rather than this step's victim.
> - At 1fe22d9, `TransactionSettlementOrigin` pinned this transaction's `settleAndRefreshLeg` call on the `findLegLoop` leg for `m.marketId`.
>
> Close by:
> 1. Add `findLegIdx pV (m.marketId) = some legIdx`, or `(pV.legs legIdx).market = mktKey`, to `LiquidateStep`, `.clearDeadLeg` and both commit effects.
> 2. Carry the step's victim key into `StepShortfallProvenance`, i.e. `kP = vicKey`/`pflKey`, with the same leg pin.
> 3. Drop the `sf = 0 ∨` escape for the step's own market.
>
> Separately, the takeover frame, the Op 24/25 frames and the Op 6/7/8/9/12 trace constructors now require `DexHasVaultSpl` / `TradeDexHasVaultSpl` (every DEX on the program id has a classic-SPL vault). A permissionless Token-2022 `InitDex` falsifies it, which is the #175 issue. The 1fe22d9 versions required only `w.dexKey`'s vault to be classic SPL.

#179 needs no comment: its content is restored, and its only residual is gap (ii), which #175 tracks.
