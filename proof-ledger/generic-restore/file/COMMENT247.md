**#247 Audit and the #200 generic restore (#B1–#B6): please write new Audit promises as instances of six generic statements, not as new bespoke ones.**

#200's 529 WEAKER rows are planned as instances or corollaries of six generic statements, one issue each:
- `ExitStepIff` (#B1);
- its `tok` parameter (#B2);
- `ComposedStep` / `twoProg_trace` / `twoProg_liveness` (#B3);
- `RiskGatedLegOp` (#B4);
- `OpOutcome` with a field footprint (#B5);
- `ProgramContract` (#B6).

The plan also needs 44 per-op handler proofs (one per hand-written op, #271–#277) and Core adoption of `DslPostStage` for Ops 0 / 2 / 7 / 10 / 11 / 12 / 13 / 17 / 23 (#270).

For the #247 port this means:
1. **New Audit promises are written as instances** of these definitions, not as new hand-stated `*Settles` / `*Live` / `*Forward` promises.
   - The existing ones are restated through them: `PayoutSplV1Iff`, `WithdrawVaultSettles`, `WithdrawLive`, `ClaimQuoteForwardLiveness`, `UnlockVoteCoinsForward`, `Op3ClaimEpochForward`, `TradeAuthSolvencyAndFrame`, the `Liquidate*` promises, `mktRulesFrozen`.
   - Each restatement should shrink the Audit; the audit-LOC tracker will report the delta per batch.
2. **`LocalTxSetup` leaves the Audit premises.**
   - It is replaced per op by `StrictInput.Prefix n` + the alias-reject arm, or by `PrefixWithDup n roles` for Core 11 / 19, Reward 0, Gov 7 / 8 and Incentives 6 (`https://github.com/aeyakovenko/percolator-cli/blob/master/proof-ledger/generic-restore/DUP-TABLE.md`).
   - Today only Core 11 / 12 / 19 / 23, Reward 2 / 4 and Incentives 6 / 7 state an alias reject arm.
   - Vault Ops 0 / 1 / 4 have no Audit promise at all.
3. **I3 (the Core leak in the Vault / Insurance / Reward audits) closes through #B3's `CalleeContract`.** The cross-program audits then cite Core's Audit instances, not Core code. The lean-svm half is aeyakovenko/lean-svm#COMPOSED.
4. **`mktRulesFrozen` becomes a derived field footprint (#B5).** Buffer / cumBadDebtPaid and the oracle fields are framed on every op by construction, which closes S06 / S11.
