# Proof-ledger review @14c4c52 (#194 Op 9 SettleMaturedWithdrawVault, PROGRAM CHANGE)

LEDGER 14c4c52: 258 same, 0 changed, 0 missing-unreviewed, 495 replaced-ok, 7 replaced-WEAKER

- 31 rows: EQUIVALENT-under-program-change. The statement and context are unchanged. The only changed deps are the new
  `dispatch` arm and handler, plus the vault ELF pin for `certified_percolatorVault_*` (63288 / 593c60c7… → 69120 /
  abffc019…, which `TypedCertifiedIndex` carries).
- 7 rows: WEAKER. The adversary step relation was narrowed so that it excludes the permissionless Op 9 (draft below).

## DRAFT regression (not filed): trace-level vault guarantees no longer cover the permissionless Op 9

**Title:** #194: Op 9 (SettleMaturedWithdrawVault) is excluded from every vault trace relation, so the share-ledger,
queue-NI and LP-A exact-payout and liveness theorems no longer cover a third-party keeper

Before 14c4c52, opcode 9 was the invalid-instruction reject, so it fell inside the `9 ≤ op` disjunct of every
trace step relation. 14c4c52 makes Op 9 a real, **permissionless** state-changing instruction. It burns shares, decrements
`totalPendingShares`, pays out through the Core CPI and can close a receipt. The trace relations were then
narrowed so that Op 9 is outside all of them:

```
-- AbstractVaultQueueLiveStep.CompiledVaultLiveQueueStep.vaultQueueOp  (and TypedVaultQueueNiTrace.CompiledVaultQueueStep)
- (kind : ix.size = 0 ∨ byteArrayRead ix 0 = 5 ∨ byteArrayRead ix 0 = 6 ∨ 9 ≤ byteArrayRead ix 0)
+ (kind : ix.size = 0 ∨ byteArrayRead ix 0 = 5 ∨ byteArrayRead ix 0 = 6 ∨ 10 ≤ byteArrayRead ix 0)

-- AbstractSameSlotPool.PoolFlowStep.vaultExecute  and  TypedShareLedgerVaultWithdrawFinal.VaultCompiledStepNoSelf.execute
+ (noSettle : byteArrayRead ix 0 ≠ 9)
```

Upstream says so itself (TypedShareLedgerVaultWithdrawFinal.lean:437): "`noSettle` keeps Op 9 … outside this
relation: its chain-level share-ledger refinement is not proved here".

Affected ledger rows. Their statement text is unchanged, but their quantification over adversary traces is now narrower:
- `TypedShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger`, `vault_compiled_trace_bootstrapped_dead_immutable`
- `TypedVaultQueueNiTrace.compiled_vault_queue_ni`
- `TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout`, `compiled_lp_a_exit_liveness`
  (via `AbstractVaultQueueLiveStory.*`)
- `TypedSameSlotPool.fresh_slot_net`, `fresh_slot_payout`

User-flow impact: any keeper can now run Op 9 on another LP's matured receipt in the middle of LP A's queue window. That
step changes `totalShares`, `totalPendingShares`, NAV and the Core portfolio. The compiled guarantees that LP A's
queued payout is exact and live, and that the share ledger is conserved, say nothing about such traces.

Handler-level Op 9 facts do exist in `AbstractVaultDustSettle*`:
- `compiled_settle_pays_request_owner`: the destination token account's owner field equals `receipt.owner`, its mint
  equals `dex.quoteMint`, and it is initialized.
- `compiled_settle_matured_accounting`: the request is past both its unlock slot and the lockup, and pending is decremented.
- `compiled_settle_payout`: payout ≤ live payout and ≤ `pend*exitCapPayout/pending`, and the exit gate holds.

None of these is composed into the trace relations above. There is also no general theorem that the receipt's pending
amount is 0 after a successful Op 9 (no double pay); that is shown only on the concrete fixture (`settle_no_request_rejects`).

**Fix:** add an Op 9 constructor (or drop `noSettle`) and prove each trace invariant for it. The arithmetic is the
Op 3 queued path, which is already covered. Also prove generally that pending is 0 after Op 9.
