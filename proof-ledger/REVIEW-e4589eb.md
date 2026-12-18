# Proof-ledger review: 40245d6 → c1f3193 → e4589eb (lean-svm 2bd33f1 → 4965422 → 0de4c33)

This review covers two upstream commits:

- **c1f3193** "Generate permissionless wind-down from a checked two-phase byte update" (#232). Parent 40245d6.
  lean-svm 2bd33f1 → 4965422 ("Verify a status update across a clock read from its account queries": new
  `Verify/QueryByte.lean` +108; `QueryDecode.lean` +45 / −16, adding `decode_after`).
- **e4589eb** "Preserve the funded insurance pool invariant across compiled queue histories" (#232). Parent c1f3193.
  lean-svm 4965422 → 0de4c33 ("Bound a receipt queue by the indexed supply after locked shares": new
  `Verify/ReceiptIndex.lean` +64).

```
LEDGER 40245d6: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (REVIEW-40245d6)
LEDGER c1f3193: 21 same, 5 changed, 9 missing-unreviewed, 179 replaced-ok, 546 replaced-WEAKER   (before this review)
LEDGER e4589eb: 21 same, 5 changed, 9 missing-unreviewed, 179 replaced-ok, 546 replaced-WEAKER   (before; the same 14 rows)
LEDGER e4589eb: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (after; re-pinned)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` in `/home/ubuntu/build-tree/read-bec5e1c` and
`/home/ubuntu/build-tree/lean-svm`, plus the ledger indexer. Nothing was built.

Abbreviations: `QB` = lean-svm `Verify/QueryByte.lean`, `QD` = `Verify/QueryDecode.lean`, `RI` = `Verify/ReceiptIndex.lean`,
`ASS` = `AbstractSimpleSpecs.lean`, `PWD` = `PromiseWindDown.lean`, `RWD` = `RefineWindDown.lean`,
`P6R` = `Promise6ProgCompiledRefinement.lean`, `FWD` = `PromiseInsBufDelayedExitFwd.lean`.

## Result

**#232 ask 1, one line:** the first **Core** handler is now generated from a contract value. Op 14 `handleStartWindDown` =
`unpack1; windDownAction.run getClockSlot …`, validated by generic lean-svm `Query.ByteUpdate.verify`. Every other Core
handler is still hand-validated. e4589eb carries the insurance invariant (`Safe`, which includes `GlobalSafe`) from the
start along histories that are **queue-only, on one pool, within one slot**. No row is restored and every verdict is kept.

### c1f3193: Op 14 StartWindDown

- **(1) Does `percolator.so` change? Pin unchanged. Same behaviour by upstream's own `rfl`. Byte identity not reproduced by us.**
  - `Percolator/Core/SimpleOps.lean` changed (+22 / −12). It now imports `LeanSVM.Verify.QueryByte`, so a Core program
    file imports a Verify module, as `InsuranceModule.lean` already does.
  - `TypedCertifiedIndex` / `TypedCertifiedCore` are untouched: Core is 113584 B, sha `29e04478…d25f`. The commit body
    claims only "Preserve the 113584-byte Core ELF". It says nothing about the sha.
  - Upstream proves `start_unpack` (ASS, private) with `simp only [handleStartWindDown, StartWindDownAccs.unpack,
    ByteUpdate.run, windDownAction, checkWritable, …]; rfl`. It equates the new handler to
    `StartWindDownAccs.unpack >>= require status==ACTIVE; getClockSlot; (windDownAction.value () slot).run; set_status`,
    which is the old handler's shape. This is an equality of `SolanaM` terms after monad-law rewrites. It shows the same
    behaviour, not the same bytes; for bytes, the unchanged pin is the evidence. Only the value phase needs the hand table
    below.

  | Old (40245d6) | New (c1f3193) | Same? |
  |---|---|---|
  | `StartWindDownAccs.unpack` = `parseStrict1 … aliasedAccounts`, `checkWritable` (invalidAccountData), `checkOwned` (owner = progId / illegalOwner, `dataLen == MktOff.size` / invalidAccountData), `checkMagic` (invalidMagic) | `unpack1 input PErr.aliasedAccounts`, then `read`: `check writable` invalidAccountData, `same (.owner) .program` illegalOwner, `size == Market.size` invalidAccountData, `tag 0 == MAGIC_MARKET` invalidMagic | yes (`start_unpack` rfl) |
  | `require (get_status == ACTIVE) invalidStatus` | `check (byte statusOff == STATUS_ACTIVE) invalidStatus` (last check in `read`) | yes |
  | `getClockSlot` | `ByteUpdate.run`: `let slot ← clock` between `read` and `value` | yes |
  | `get_lastOracleSlot`, `get_maxStaleness` (u64, in that order, after the clock) | `word () lastOracleSlotOff`, `word () maxStalenessOff` (same order, after the clock) | yes |
  | `age := if cur ≥ last then cur − last else 0; require (age > maxStale) oracleNotStale` | identical expression, `check (age > limit) PErr.oracleNotStale` | yes |
  | `Market.set_status mData STATUS_WINDDOWN` | `storeU8 (dataPtr mkt) statusOff STATUS_WINDDOWN` | yes (rfl) |

  No instruction-length check was added (`Query ι 0`). The program has the same require order, error codes, reads and
  single write. No CU claim: the ELF was not rebuilt. **Deploy relevance:** none if the certify step reproduces
  `29e04478…`. The live r16 Core needs no redeploy for this change.
- **(2) The generic theorem is `Query.ByteUpdate.verify` (QB). It covers a read-only query, then a clock read, then a
  value query, then one byte store to the target.**

  | Premise | Class | Discharged for op 14 by |
  |---|---|---|
  | `safe : u.Safe` (when `eval` succeeds: the target is writable and owned by pid, and `offset + 1 ≤ data.size`) | PRE (pure, per action) | `layout` (PWD), from `allowed` |
  | `S : LocalTxSetup c ms sg ix pid` | PRE: sizes, `ms.length ≤ MAX_TX_ACCOUNTS`, packet, keys `Nodup`; **any flags, any length** | caller |
  | `index : ι → Fin ms.length` | PRE | `fun _ => 0` |
  | `time : TxExecState … clock … c.slot w` | per-program clock lemma | `fwd_clock_of getClockSlot` |
  | `route : prog st = u.run clock (cursor S index) st` | per-program dispatch | `dispatch_route` + `fwd_unpack1` (`1 ≤ n`, nonDup on slot 0) |

  - **Conclusion:** `Verified (u.model x c.slot) … prog (dirtyData [target]) (u.Written …)`. `model` is
    `.store k offset [v]` when `eval = .ok v` and `.require false` otherwise. `Performs` proves the exact error code, but,
    as with `Query.Update`, `model` drops it.
  - `decode_after` (QD) is new. It shows the query primitives still read the original inputs after a syscall, given a
    stack-only frame. That is what allows the value phase to run after the clock.
  - **Flags and trailing accounts (the question #233 asks), by signature:** both `ByteUpdate.verify` and `Query.Update.verify` are
    already generic in `ms`, `sg` and `index`. `LocalTxSetup` requires only distinct keys and size bounds, with any
    writable or signer flags and any number of accounts. Trailing accounts must still have distinct keys (`keys.Nodup`). The contract reads `x.writable` from the metas, so a read-only
    market would be a modeled reject. **The narrowing is percolator-side:** `windDown_verified` fixes
    `ms = windDownMetas = [⟨mkt, true⟩]` and `sg = []`, as `request_verified` fixes `requestMetas`. #233's lean-svm ask therefore looks already met by signature. No
    general-`ms` instantiation exists yet, and we built nothing. What remains is restating the percolator instantiations over a general `ms`.
  - **Op 14 has no user-shape gap.** The CLI's `startWindDown` sends exactly `[w(market)]`
    (`src/lean/instructions.ts:302`), and the keeper or fee payer is not an instruction account. Generalizing
    `windDown_verified` to `1 ≤ ms.length` is cheap, because `fwd_unpack1` already takes `1 ≤ n`. That is an ask under
    #233, not a new issue.
- **(3) Op 14 rows: all equal-or-stronger.**

  | Item | Status | Verdict |
  |---|---|---|
  | `TypedWindDownAndLiveness.op14_startWindDown_constructive` → `RWD.op14_startWindDown_constructive` (pinned row) | statement and ctx identical. The proof now uses `(windDown_verified S tag).forward` plus `startWindDown_checked` for the readback | EQUIVALENT (kept) |
  | `validate_windDown` (public `Validates`, on `M₁`, `[]`) | → private `windDown_verified` (`Verified` ⊇ `Validates` + `Written` forward). Exported only through `windDown_refines` (`Outcome`) | equal content, **less public** |
  | `windDown_refines` | `contract c k` → `contract c pid k ix` (= `windDownAction.model`). On `M₁` it is the same accept set as the old `ready` + scope owner / writable | EQUIVALENT |
  | `ready` / `eligible` | → `allowed` (PWD) + generic `ByteUpdate.enabled`. Size is now `UInt64.ofNat size = Market.size`, where it was a Nat `==`. These are equal under `MAX_PERMITTED_DATA_LENGTH` | EQUIVALENT |
  | `permissionless` | gains a universally quantified `ix` | EQUIVALENT |
  | `compiled_startWindDown_needs_stale_oracle` (PromiseCoreOutageWindDown:247), `handleStartWindDown_spec`, `startWindDown_effect`, `startWindDown_checked`, `startWindDown_both`, `startWindDown_witness` | not pinned ledger rows. Statement text untouched; `startWindDown_checked` only gained `rw [start_unpack]` in its proof | unchanged |
  | `TypedToken2022Chain.token2022_startWindDown_preserves_globalInv` | WEAKER since ca1d7ab (Token-2022 global-invariant chain) | not restorable (nothing new here) |

  The other 13 moved rows (`TypedCertifiedCore.*` ×4, `TypedEntrypointDispatch.{entry_ok_iff, core_entrypoint_protocol}`,
  `typed_of_exec`, `compiled_core_liveOp_tracked_market_ins_buf_laws`, op13 / op16 / op17 / op19 ×2) moved only because
  `Core.dispatch` reaches `handleStartWindDown`. A per-row probe (`explain_tdeps` 40245d6 → c1f3193 on each pinned
  replacement) shows statement and ctx identical, with `handleStartWindDown` the **only** changed reachable definition.
  All verdicts are kept.
- **(4) LOC and pins.**
  - Verify 42,560 → **42,518** (−42: RWD −79, PWD +21, ASS +16). `SimpleOps.lean` +10.
  - README / PROOFS still quote `13,114` implementation LOC. That figure misses the +10 here and the +16 in
    `InsuranceModule.lean` (d46f3a6).
  - lean-svm: of the pinned `CheckedDispatch` / `CertifiedAdmissibility` / `World` / `Compiler/*` / `RecordAction` /
    `HandlerGuard`, **none changed** over 2bd33f1..0de4c33. Only `Verify.lean` (imports), `QueryByte`, `QueryDecode` and
    `ReceiptIndex` changed.
  - No forbidden construct (`sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` / `extern` / `unsafe`) in
    the added lines of either repo.
- **(5) Indexer note (ours).** The ledger fingerprint of `handleStartWindDown` does **not** reach `windDownAction`. The
  dotted token `windDownAction.run` does not resolve in `resolve_def`. In 40245d6, `(requestAction kind).run` did resolve.
  So a future edit to the op 14 check list moves no ledger row, and only the Core ELF sha pin guards it. The fix belongs
  in `scripts/proof_ledger.py`: try dotted prefixes of unresolved tokens. It is not done here, because it changes
  fingerprints ledger-wide.

### e4589eb: insurance queue histories

- **(6) Is `GlobalSafe` now derived along histories? Yes, from the start, but only for queue-only histories on one pool
  within one slot.**
  - New `Safe w pid pool keys rules auth₀ cap s c` (P6R) bundles four things:
    - `LedgerFunds c`;
    - `Book` = lean-svm `ReceiptPoolTrace.Index.Valid` (RI): `keys` is Nodup and **complete** (`k ∈ keys ↔ belongs pid
      pool c k`, i.e. owner, size, magic and pool), the sum of balances plus DEAD shares is at most `totalShares`, and
      pending ≤ shares per receipt;
    - `Percolator6ChainRel w c (insuranceView s c pool keys)`, i.e. DexMatch, `w.Inv c` and the slot;
    - `GlobalSafe`.
  - `cancel_safe` / `request_safe` now map `Safe c` to `Safe y` (with `CompiledPercolator6Step` and `Appends`). The old
    caller-supplied `rs` / `other` / `cover` premises are gone. `cover` is now derived from the Book (`Valid.cover`).
  - `history`: `Safe start` plus a `TraceLedger (Action P pid pool) start c log` gives `CompiledPercolator6Trace`,
    `LedgerTrace w start (log.map Event.core) c` and `Safe c`. `Action` admits only **enabled** signed cancel or request
    steps (rejected transactions roll back, so they are not events). Queue steps are logged as Core `.idle`.
  - `replace` composes cancel then re-request in one history, keeps `Safe`, and pins the final receipt. FWD
    `ins_buf_cancel_and_rerequest_exists` also exposes `RequestReady` and `pending = 0` at the intermediate chain.
  - **What remains assumed or uncovered:**
    - `Safe start` is a premise (not from genesis). `s : W` is now tied to the chain by `Percolator6ChainRel` for the DEX
      fields, and the insurance fields come from `insuranceView`.
    - Histories contain **only** cancel and request. There is no deposit, withdraw, close, payout, Core, vault or buffer
      step, so there is no pool NAV, no LpHolding and no payout over histories.
    - The metas are still the fixed `cancelMetas` / `requestMetas` (#233).
    - **Single slot.** `executeChainTxn` preserves `c.slot` (lean-svm `executeChainTxn_slot_eq`). `Safe.linked` fixes
      `s.slot = c.slot`, and `s` is fixed across `history`, so every history has one slot. A request → wait → withdraw
      flow is outside it.
  - **Per lemma:** `cancel_safe` / `request_safe` now need a stronger premise (`Safe`, which includes the complete Book)
    in place of a bare `GlobalSafe`. `history` derives that premise from the start, so composed with it they are
    STRONGER. None of them is a pinned row.
- **(7) Rows: none restorable.**
  - `TypedCancelRequeue.ins_cancel_request_exists`: the `LedgerTrace` / `GlobalSafe` composition gap is **closed** by
    `replace`. It stays WEAKER on transaction shape (fixed metas, owner read-only, no trailing accounts) and on the
    `Funded` / `P.Signed` premises, as in REVIEW-40245d6 §1c (#233). Reason refreshed.
  - The 7 other WEAKER rows whose reasons cited `cancel_safe` / `request_safe` (`lp_no_dilution_over_full_interleaved_trace`,
    `agaveTrace_general_pool_nav`, `interleaved_agave_module_pool_nav`, `combinedBufTrace_refines_bufferTrace`,
    `compiled_core_liveOps_discharge_ins_buf_laws`, `history_pool_nav`, `compiled_core_and_pool_trace_nav`) need pool
    NAV, LpHolding, deposits, payout or Core interleaving. `history` has none of these. Reasons refreshed, still WEAKER.
  - S01 queue-adjacent rows checked:
    - `compiled_ins_buf_queue_summary` needs a NAV `Good` / fronting ratio over a `CompiledInsBufQueueTrace`.
    - `ins_compiled_trace_preserves_shareLedgerInv` covers `InsCompiledTraceNoSelf`, which includes deposit, withdraw
      and close. `Book` is its queue-only analogue.

    Both stay WEAKER.
- **(8) LOC.** Verify 42,518 → **42,659** (+141, P6R +182 / −43). Net over 40245d6: **+99**, so 2,659 over the 40K goal.
  lean-svm +64 (RI). No program file changed in e4589eb.

## lean-svm 2bd33f1 → 4965422 → 0de4c33

| Item | Where | Note |
|---|---|---|
| `ByteUpdate` (`target`, `offset`, `read : Query ι 0 α`, `value : α → slot → Query ι 0 UInt8`), `run`, `eval`, `Safe`, `contract`, `model`, `Written` | QB | read checks, then the clock, then the value query, then one `storeU8` to the target |
| `ByteUpdate.enabled`, `performs` (exact error code), `verify` | QB | the generic `Verified` for the byte-update shape; any `ms` / `sg` / `index` |
| `decode_after` (`decode` is now a corollary) | QD | the primitives read the original inputs after any stack-only frame (e.g. a syscall) |
| `ReceiptPoolTrace.Index` (`member`, `balance`, `pending`, `supply`), `Valid` (`unique`, `complete`, `supply`, `covered`), `Valid.cover`, `Valid.edit` | RI | receipt book over the complete receipt set. DEAD shares count in supply. `edit` covers request / cancel / mint / burn when the supply delta equals the balance delta |

`CheckedDispatch`, `CertifiedAdmissibility`, `World`, `Compiler/*`, `RecordAction` and `HandlerGuard` are not touched.

## 1. Ledger rows

Re-pinned at e4589eb by a new `40245d6..e4589eb` section in `make_replacements.py`:

| Rows | Count | Verdict |
|---|---|---|
| `op14_startWindDown_constructive` | 1 | EQUIVALENT (kept; reason notes `windDown_verified` / ByteUpdate.verify) |
| Core-dispatch rows moved only via the `handleStartWindDown` body | 13 | kept (STRONGER / EQUIVALENT / SUBSUMED-HELPER as before) |
| `ins_cancel_request_exists` | 1 | WEAKER (composition gap closed; shape gap remains) |
| the 7 WEAKER rows citing `cancel_safe` / `request_safe` | 7 | WEAKER (reasons refreshed to `Safe` / `history`) |

## 2. Verdict and asks (all fit #232 / #233 / #229 / #169; no new issue)

1. **(#232 ask 1)** The first Core handler is generated (op 14, `ByteUpdate`). Next is a CPI- or lamport-carrying update
   shape for the remaining Core and insurance handlers.
2. **(#233, sharpened)** The lean-svm side is already generic: `Query.Update.verify` and `ByteUpdate.verify` take any
   `ms` / `sg` / `index` under `LocalTxSetup` (distinct keys only). Only the percolator instantiations fix the metas
   (`requestMetas`, `cancelMetas`, `windDownMetas`). Restate `request_verified` / `cancel_*` / `windDown_verified` over
   any `ms` whose first N keys are the roles. This restores the 3 rows of REVIEW-40245d6 §1c.
3. **(#229)** Extend `history` beyond queue ops and across slots.
   - Add deposit / withdraw / close Actions with a Book edit. `Valid.edit` already handles mint and burn through the
     supply delta.
   - Add a clock-advance step that re-indexes `s` per slot. Request → wait → withdraw needs this; more `Action`
     constructors alone are not enough.
   - Then add Core / vault interleaving, and derive `Safe start` from genesis.
4. **(#232) Expose the exact error code.** `Performs` is proved in both generators but dropped by `model`.
5. **(ours) Indexer.** Resolve dotted tokens (`windDownAction.run`) so fingerprints cover generated action values.

**Distinct-finding check.** No user-money flow gap was found. The Core and insurance programs are unchanged (Core pin
untouched, `start_unpack` rfl). Every op 14 statement is equal-or-stronger, apart from the visibility of
`validate_windDown` (now private). The queue-history work closes a composition gap without restoring a row. No new issue.

## Files

- `proof-ledger/REVIEW-e4589eb.md` (this file; it covers c1f3193 and e4589eb).
- `proof-ledger/make_replacements.py`: new section `40245d6..e4589eb` (14 Core rows re-reviewed with verdicts kept; 8
  WEAKER insurance-queue reasons refreshed).
- `proof-ledger/replacements.tsv`: regenerated with pins at e4589eb. No verdict changes.
