# Proof-ledger review: 9cb1abc (#171 Swap #9) and e3c58de (#171 Swap #12)

Date 2026-12-15. Read-only; statements were read, not rebuilt.

```
LEDGER e3c58de: 500 same, 0 changed, 0 missing-unreviewed, 248 replaced-ok, 12 replaced-WEAKER
LEDGER 9cb1abc: 502 same, 0 changed, 0 missing-unreviewed, 246 replaced-ok, 12 replaced-WEAKER
```

The 12 WEAKER rows are unchanged from the 1eb37a8 review: 8 rows with the leg-pin residual, now tracked as #182, and 4 rows whose only gap is the premise #175 tracks.

**No new draft issue.** Both swaps lose nothing at the compiled level.

## 9cb1abc: TypedWinnerFronted* → AbstractWinnerFronted* (#162 / #168 headlines)

All 6 rows are **EQUIVALENT**.

### Hypotheses

The old explicit Op 23 hypotheses moved verbatim into `structure Op23ClosePre` (AbstractWinnerFrontedDirectChain.lean:30). These are:

- the transaction bundle `b`, `nonDup` and distinct keys;
- `ChainDataBounded` and the account lookups;
- owners and sizes, `hMcSz`, `hLen`, `hOp`;
- `matcherFront`, `sysInvokeSignedC` and `hCpiFrame`;
- the matcher return block (`mcRet`);
- `SettledMatcherTailReady`, `hMode`, `hMkt`, `hQuoteOk` and `SettledMultiHyps`;
- the Dex and portfolio metadata.

### Trace

`WinnerFrontedTrace` and `WinnerFrontedMultiLeg{,Direct}Trace` changed only in form. Their inline `op23CalleeLinked` field became `def Op23CalleeLinkedStep` (AbstractWinnerFrontedSetup.lean:64), with an identical body:

- `matcherFront` on the serialized transaction;
- `isProgInv` and `marshalCpiCalleeState`;
- `OracleAmmMatcher.entrypoint` on the marshaled callee state;
- `sysInvokeSignedC`, then `Core.dispatch`, `Core.entrypoint` and `commitTx`.

The Op 10 (`RefreshLeg`) and Op 7 (`WithdrawCollateral`) `CompiledTxStep` fields are unchanged.

### Per-theorem notes

- **#162 `winner_fronted_op23_op10_op7_exact_chain`.**
  - The old `hSide : takerIsLong = 1` is now `Op23ClosePre.hSide` (`1 ∨ 0`) together with `hLong : takerIsLong = 1`.
  - Under mode 1 with `takerIsLong = 1`, `offerLongPfl`/`offerShortPfl` reduce to `(takerData, lpData)` because `offerTakerBuys 1 1 = false`, and `hH0Meta` reduces to `H.HL`. These are the old premises.
  - The conclusion (`payout = capital + realized posPnl`, exact SPL credit) is unchanged.
- **#168 `winner_fronted_multiLeg_op23_op10_op7_chain`.**
  - The bd627d7 baseline already required `takerIsLong = 1`; that restriction is #172 and is not a new weakening.
  - The `if side = 1 …` and `postTradeTaker*` forms are specialized to `slotL` and `postTradeHdrL`/`LegL`. These are definitionally equal under that premise.
  - Still proven: every partial `w` within the remaining-legs IM gate, an SPL credit of exactly `w`, and preservation of the sibling legs.
- **#168 `winner_fronted_multiLeg_op23_op7_direct_chain`.**
  - Both sides are kept.
  - The only addition is `Op23ClosePre.hM0Meta`: market magic, `dex = K.dexKey`, `status = ACTIVE`. It was absent at bd627d7.
  - It holds whenever the theorem is non-vacuous. In-trade realization happens only on an ACTIVE market: `Core/Kernels.lean:660` defers to Resolve/Claim otherwise. Core also validates the market's magic and dex. So it is not a new obligation for a real deployment.
- **The 3 concrete witnesses.**
  - The statement text is identical, with the same concrete amounts.
  - The changed reachable definitions are `Op23CalleeLinkedStep` (identical body) and the consolidated fixture byte builders (`f*Pieces`/`m*Pieces` → `mkAmmCtxPieces` etc.).

## e3c58de: TypedGenesisNonFlatExits → AbstractGenesisNonFlatExits

Both rows are **EQUIVALENT**.

The genesis premises (`w`, `CleanGenesis`, `InitDexStep`, `AgaveTrace`, `VaultScopedTrace`) became section `variable`s with `include genesis step scope` (AbstractGenesisNonFlatExits.lean:43-47). They are still binders of both theorems.

- **`op7_withdraw_open_multiLeg_from_genesis`.** Only `X.readBytes a.data` → `mktOf`/`pflOf`/`dexOf a` and a `let ms := withdrawMultiMetas …` changed. Unchanged:
  - the compiled `Core.dispatch` / `handleWithdrawCollateral` run;
  - `ProgramAgaveStep`;
  - the frame;
  - the exact capital, vault and SPL deltas.
- **`ins_delayed_request_and_withdraw_from_genesis`.** These conjuncts are folded verbatim into `abbrev InsWdPost` (:30); only the conjunct order changed:
  - the `handleWithdraw` run;
  - the `totalShares` and receipt-shares decrements;
  - `0 < wdPayNat → ∃ payout` with the SPL dest, vault and `poolCash` deltas.

## Tool limit found

The extractor ignores section `variable` / `include` binders. As a result:

- moving binders into section variables shows up as a statement diff, which happened here;
- a premise added only through `variable` + `include` would not show in the statement text.

This limit is now documented in `scripts/proof_ledger.py`. Rows that move into files with `include` should be read with the section header.
