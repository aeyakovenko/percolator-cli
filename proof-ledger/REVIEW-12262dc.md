# Proof-ledger review: df0a665 (#182 / #183 fixes) and 12262dc (#181 program change)

Date 2026-12-15. Read-only; statements and section contexts were read, not rebuilt.

```
LEDGER df0a665: 484 same, 0 changed, 0 missing-unreviewed, 276 replaced-ok, 0 replaced-WEAKER
LEDGER 12262dc: 453 same, 0 changed, 0 missing-unreviewed, 307 replaced-ok, 0 replaced-WEAKER
```

## df0a665: the 15 buffer-shortfall rows (the former 10 WEAKER rows plus 5 helpers)

### (a) The provenance victim is the step's actual victim

- `Core21OpKind.liquidateMode0` and `.clearDeadLeg` now carry `(targetMkt, vicKey)`.
- The compiled tagged steps fix both from the transaction: `op12` uses `liqIxKind metas ix = .liquidateMode0 (metaKeyOrZero metas 1) (metaKeyOrZero metas 2)` and `op13` uses `.clearDeadLeg (metaKeyOrZero metas 1) (metaKeyOrZero metas 2)` (AbstractBufferShortfallSteps.lean:74, :139). These are the instruction's own market and portfolio accounts; the account order is dex, mkt, victim/pfl.
- `StepShortfallProvenance mktKey` → `BankruptTargetProvenance`:
  - when `kM = mktKey`: `ChargeEffect ∧ ∃ p legIdx, w.portfolios kP = some p ∧ (p.legs legIdx).marketId = m.marketId ∧ SettlementExact …`;
  - otherwise: `sf = 0 ∧ m' = m`.
- There is no free portfolio and no `sf = 0` escape for the target market.
- `StepRecordsEvent` binds `w`/`w'` to the step's actual `AccountDb` through `AbsRel`.
- `liq_commit_effect` and `clearDeadLeg_commit_effect` also state `mktKey = metas[1]`, `vic/pflKey = metas[2]`.

Nit: the per-event conjunct exported by `compiled_core21_buffer_shortfall_trace_conservation` is `∃ w w' m m' sf, …`, without `AbsRel c w`. The chain-bound version lives in the trace hypothesis (`StepRecordsEvent`) and follows from it by induction. Worth exporting directly; this is cosmetic.

### (b) The single-DEX premise is about the instruction's own DEX

- `SingleDexHasVaultSpl progId c (metaKeyOrZero metas 0)`, and at Layer 2 `∀ d, w.dex (metaKeyOrZero metas 0) = some d → …`, apply only to the instruction's Dex account (metas[0]).
- That is the same scope as the 1fe22d9 premise `w.Inv c`, which constrained `w.dexKey`'s vault.
- It is dischargeable for any classic-SPL-vault DEX regardless of other DEXes on the program id. `AbstractBufferShortfallCoexist.classic_spl_coexists_with_token2022_dex` is a concrete witness with a foreign Token-2022 DEX present.

### (c) Nothing else weakened

- Comparing every replacement fingerprint at 6c23b63 against df0a665, only the 15 rows changed.
- 71f0be8 (Swap #15) touched no ledger row.

### Verdict

- The 10 former WEAKER rows are now **EQUIVALENT**; the 5 helpers stay SUBSUMED-HELPER.
- **#182 and #183 are fully closed** at the compiled level, apart from the cosmetic nit above.

## 12262dc: program source change (`PercolatorVault.handleCancelVaultAmmExit`, Op 8, #181)

- 35 rows were FOUND-CHANGED and 13 replacement pins went stale. For every one of them, the statement and section context are identical. The only reachable definition that changed is `handleCancelVaultAmmExit`; one row also newly reaches `MAGIC_MRET` and `getClockSlot`.
- **What Op 8 now does:** when `totalPendingShares > 0`, it also requires `ammCtx` dataLen = `AmmOff.size`, magic = `MAGIC_MRET`, and `exitUnlockSlot = 0 ∨ curSlot < exitUnlockSlot`. This can only make Op 8 fail more often.
- **No row's conclusion needs Op 8 to succeed.** The other rows concern exits, withdrawals, deposits, requests and cancel-withdraw, which are Op 3/2/5/6. The history, non-interference and trace rows quantify over steps that actually occurred.
- **The one Op 8 row:** `TypedVaultAuditSpecs.op8_full_preconditions_and_symmetric_ungriefability` assumes Op 8 succeeded (`h : handleCancelVaultAmmExit … = .ok`) and concludes its necessary preconditions. The extra guard keeps it true. The new guard itself is proven in `AbstractVaultCancelUnlockedGuard`.
- All 35 are recorded as **EQUIVALENT-with-source-change**; rows with an earlier review keep that review and get the note appended.
- **For the record:** mainnet round 13's vault bytes still contain the **old** Op 8, without the #181 guard.
