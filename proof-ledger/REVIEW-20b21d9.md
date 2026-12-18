# Proof-ledger review: e4589eb → 20b21d9 (lean-svm 0de4c33, unchanged)

This review covers one upstream commit:

- **20b21d9** "Prove queue outcomes and requeue for writable fee payers and trailing accounts" (#233, #232). Parent
  e4589eb. Proof-only: `InsuranceContract.lean` +41 / −30, `PromiseInsBufDelayedExitFwd.lean` +69 / −44,
  `Promise6ProgCompiledRefinement.lean` +14 / −12, plus README / PROOFS / INVARIANTS.

```
LEDGER e4589eb:  21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (REVIEW-e4589eb)
LEDGER 20b21d9:  21 same, 0 changed, 1 missing-unreviewed, 192 replaced-ok, 546 replaced-WEAKER   (before this review)
LEDGER 20b21d9:  21 same, 0 changed, 0 missing-unreviewed, 196 replaced-ok, 543 replaced-WEAKER   (after; 3 RESTORED)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` in `/home/ubuntu/build-tree/read-bec5e1c` and
`/home/ubuntu/build-tree/lean-svm`, plus the ledger indexer. Nothing was built.

Abbreviations: `IC` = `InsuranceContract.lean`, `FWD` = `PromiseInsBufDelayedExitFwd.lean`,
`P6R` = `Promise6ProgCompiledRefinement.lean`, `CCA` = lean-svm `Verify/ConstructiveChainAuto.lean`.

## Result

**#233, one line: closable.** Its Done-when is met: the 3 rows are RESTORED (196 ok / 543 WEAKER), and
`ins_cancel_dispatch_exists` now covers the fee-payer-writable shape. Two residuals remain, and neither is #233's:
a key that reappears at a trailing index (including a trailing copy of a role account, such as the owner) is outside
every theorem, and the queue-history layer (`history` /
`replace`) still uses the default shape. The second belongs to #229.

## 1. What changed

- **`QueueShape`** (IC:28) has the fields `receipt`, `owner`, `pool`, `market : Bool` and `extra : List TxAccMeta`.
  The defaults reproduce the old shape.
  - `cancelMetas receipt owner q = ⟨receipt, q.receipt⟩ :: ⟨owner, q.owner⟩ :: q.extra`.
  - `requestMetas pool receipt owner mkt q = ⟨pool, q.pool⟩ :: ⟨receipt, q.receipt⟩ :: ⟨owner, q.owner⟩ ::
    ⟨mkt, q.market⟩ :: q.extra`.
  - The signer list `sg` is a separate argument, as before. So every signer and writable combination, plus any
    trailing suffix, is an instance.
- **Generalized over `q`:** `cancel_enabled`, `cancel_verified`, `cancel_refines`, `cancel_checked`,
  `ins_buf_cancel_exists`, `price`, `request_enabled`, `request_verified`, `request_refines`, `request_checked`,
  `request_forward`, `ins_buf_request_withdraw_exists`, `ins_buf_request_matures_after_delay`, `cancel_step` and
  `request_step` (P6R).
- **`ins_buf_cancel_and_rerequest_exists`** takes two independent shapes: `flags` for the cancel and `q` for the
  re-request.
- **Writable receipt.** `cancel_enabled` and `request_enabled` now list `metaIsWritable … receipt = true` as a conjunct.
  Before, it was discharged by `simp` on the fixed metas. The `*_exists` theorems take `wr : q.receipt = true := by rfl`.
  The 1fe22d9 `InsCancelHyps.wRec` and `ReqHyps.wRec` required the same thing.
- **`request_forward`** (FWD:308) was private and is now public. **`request_dispatch`** (FWD:255) is new:
  `InsuranceModule.dispatch = handleRequestWithdrawK (poolOf c pool).kind` at every `sp`.
- **Still at the default shape (`q := {}`), all in P6R:**
  - `insurance_request_refines` (:901) and `insurance_cancel_refines` (:929);
  - the `Action.cancel` / `Action.request` constructors (:1018);
  - `cancel_safe` (:1062), `request_safe` (:1091) and `replace` (:1140).

  So `history` covers only the default account lists. PROOFS now says so ("one pool with the default account lists").

## 2. Tasks

### (1) `ins_cancel_dispatch_exists`: STRONGER, kept and re-pinned

- `ins_buf_cancel_exists` moved only by gaining `{q}` and `(wr : q.receipt = true := by rfl)`. At `q = {}` it is the
  e4589eb statement verbatim, so the new statement is equal-or-stronger than the one reviewed before.
- The new `wr` premise matches the old `InsCancelHyps.wRec`.
- The fee-payer shape (`q.owner = true`) is now inside it. This was the second half of #233's Done-when.
- Pins: `ins_buf_cancel_exists`, `cancel_verified`, `cancel_enabled`. `cancel_verified` with `cancel_enabled` is the
  dispatch-level head; it needs no `Funded` or `P.Signed`.

### (2) Any flags and any trailing accounts? Yes, with distinct keys only. 3 rows RESTORED.

**Coverage by signature.**
- The role accounts can have any writable flag, and `sg` is any list (any signer set).
- `extra` is any list of metas.
- The only remaining shape constraint comes from `LocalTxSetup` (CCA:88):
  - `sizes ≤ MAX_PERMITTED_DATA_LENGTH`;
  - `count ≤ MAX_TX_ACCOUNTS`;
  - `packet ≤ PACKET_DATA_SIZE`;
  - `(metas.map key).Nodup` over **the whole list**. All keys must be distinct, trailing ones included.

**Residual (accepted, recorded in every reason): any key that reappears at a trailing index.** This includes a
trailing copy of a role account, for example the owner or fee payer passed again as a remaining account.
- Agave serializes such a key as a dup marker. Old `parseStrict2` / `parseStrict4` check non-dup only for the role
  slots, and `strict4` uses `hNonDup` only for k < 4. So the 1fe22d9 SvmState statements covered this case.
- Now no theorem covers it. `request_*` / `cancel_*` need Nodup, and `alias_*` (`QueueAlias` = `Aliased 2` / `Aliased 4`,
  FWD:47) looks only at the role slots.
- This residual is relative to 1fe22d9 and existed before 20b21d9; this commit did not introduce it.
- The program ignores trailing accounts, so this is proof scope only and has no user-money effect. The CLI never
  repeats a key.

**Old statements (1fe22d9) vs new head, per row.**

| Row | Old statement | New head (pre-state only) | Verdict |
|---|---|---|---|
| `TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists` | `ReqHyps` on an arbitrary `SvmState` where `parseStrict4` succeeds (any flags, any trailing accounts), `hpeek` → `dispatch = .ok s1 ∧ ReqPost` | `request_forward (S : LocalTxSetup c (requestMetas … q) …) R auth idle wr` → `TxExecution (dirtyData [receipt]) dispatch sPre (receipt = requested …)` | **STRONGER, RESTORED** |
| `TypedInsRequestCloseExists.handleRequestWithdrawK_exists` | same, at handler level, **any `kind`** | `request_dispatch` + `request_forward` (kind = pool's byte) | **SUBSUMED-HELPER, RESTORED** |
| `TypedCancelRequeue.ins_cancel_request_exists` | cancel at `s0`, then an **assumed** `hSync` to an arbitrary `s2` (later slot allowed; pool and market arbitrary), then `InsReqPrep` re-request → both dispatches ok | (a) `ins_buf_cancel_and_rerequest_exists` with independent `flags` / `q`; (b) `cancel_verified` + `cancel_enabled` and `request_forward` at any chain with `pending = 0` | **STRONGER, RESTORED** |

**`ReqHyps` / `ReqPost` mapped field by field** (`RequestReady`, IC:94; unchanged in 20b21d9):

| Old (`ReqHyps`) | New |
|---|---|
| `ixLen ≥ 9` | `len : 9 ≤ ix.size` |
| `wRec` | `wr : q.receipt = true` (`request_enabled`'s `metaIsWritable` conjunct) |
| `signer` | `auth : owner ∈ sg` |
| `ownPool` / `lenPool ≥` / `magPool` | `poolOwn` / `poolSize ≤` / `poolMagic` |
| `ownRec` / `lenRec ==` / `magRec` | `recOwn` / `recSize =` / `recMagic` |
| `poolKey` / `ownKey` | `bound` / `mine` |
| `reqPos`, `delayPos`, `mktKey`, `totPos`, `reqLe` | `pos`, `delay`, `market`, `total`, `le` |
| `pend0` | `idle` |
| `fitNav` / `fitCap` / `fitUnlock` | `navFit` / `capFit` / `slotFit` |
| `room` / `align` / `layRec` / `layTot` / `disjTot` | discharged by the serialized entry (`S.room`, `stack_aligned`, `S.facts`) |

| Old (`ReqPost`) | New |
|---|---|
| `dispatch = .ok s1`, `MemStackOr s s1 (receipt span)` | `TxExecution` = run `.ok` plus a `MemStackOr` frame on the receipt slot only |
| pending = req, requestSlot = slot, unlock = slot + delay | `requested` (IC:116) |
| exitCap = `reqCap` (via `reqLive`) | `floor(req·requestCash/tot)`. `requestCash = 0` unless `matching` (owner = pool core, size ≥ Market, magic, marketId), which is `reqLive` exactly, including the cap-0 branch |
| shares and pool totalShares unchanged | `requested` keeps `shares`; the pool is not a dirty slot |

**Error codes and aliasing.** All three old rows are success-only under a successful strict parse. No error-code or
alias outcome is lost. `alias_error` / `alias_rollback` still cover repeated role keys.

**Handler row (any `kind`).** Old `ReqHyps` does not tie `kind` to the pool byte. The only call site is
`handleRequestWithdraw = handleRequestWithdrawK (← peekPoolKind input) input` (InsuranceModule.lean:870), so no
transaction reaches a kind other than the pool's byte. `request_dispatch` makes the dispatch theorem the handler
theorem. Verdict: SUBSUMED-HELPER.

**Requeue row: why `Funded` / `P.Signed` is not a narrowing.**
- The old theorem **assumed** the cross-transaction sync.
- (a) derives it instead: it gives `S₂'` on the committed chain, `RequestReady` and `pending = 0` there, and pins the
  final receipt. A derived commit needs `ExitStep`, hence `Funded` / `P.Signed`.
- The old assumed-sync content is covered without them by (b). That is the same glue the old proof used:
  `ins_cancel_dispatch_exists`, then `ins_sync_pending_zero`, then `ins_requestWithdraw_dispatch_exists`.
- The later-slot or intervening-state case is (b): `request_forward` at any chain.
- The default-shape `replace` / `history` is **not** relied on.

**Funded caveat (heads chosen accordingly).** `ins_buf_request_withdraw_exists` / `ins_buf_cancel_exists` need
`Funded c ms`: every writable meta, `extra` included, has nonzero lamports. So a writable zero-lamport trailing account
is outside the ExitStep forms. The restored dispatch-level heads (`request_forward`, `cancel_verified`) have no such
premise.

### (3) Program / ELF unchanged; LOC; pins

- **Program.** No non-Verify `.lean` file changed (`git diff --name-only e4589eb 20b21d9`: 3 Verify files plus 3
  docs). The `TypedCertified*` pins are untouched, so the Core and insurance ELFs are unchanged by construction. No
  redeploy is relevant.
- **lean-svm pin.** `0de4c334` at both e4589eb and 20b21d9 (`lake-manifest.json` unchanged). Nothing to diff.
- **LOC.** Verify 42,659 → **42,697** (+38: IC +11, P6R +2, FWD +25), which upstream's README / PROOFS also state.
  That is 2,697 over the 40K goal. Implementation is unchanged at 13,114.
- **Hygiene count.** The count fell from 10,432 to 10,429 (`Percolator.Verify.` 9,900 → 9,897). No theorem or lemma
  was deleted: the diff has no removed `theorem` declaration, `request_dispatch` was added and `request_forward` became
  public. The likely cause is the elaborator's auxiliary declarations (for example, `cancel_enabled`'s proof is now a
  single `exact` instead of `rw … rfl`). Not reproduced, so it is **unexplained**. It is harmless for the ledger.
- **Forbidden constructs.** There is no `sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` / `extern` /
  `unsafe` in the added lines.

## 3. Ledger rows

New section `e4589eb..20b21d9` in `make_replacements.py`:

| Rows | Count | Verdict |
|---|---|---|
| `TypedInsCancelExists.ins_cancel_dispatch_exists` | 1 | STRONGER (kept, re-pinned) |
| `TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists` | 1 | WEAKER → **STRONGER** |
| `TypedInsRequestCloseExists.handleRequestWithdrawK_exists` | 1 | WEAKER → **SUBSUMED-HELPER** |
| `TypedCancelRequeue.ins_cancel_request_exists` | 1 | WEAKER → **STRONGER** |
| the 7 WEAKER queue-history rows (reasons citing `cancel_safe` / `request_safe` / `history`) | 7 | WEAKER. Reason prefixed: the history layer is still default-shape, so their "(#233)" item now belongs to #229 |

## 4. Verdict and asks (no new issue)

1. **#233: closable.** Both Done-when items are met. Upstream's commit says only "Advances #233". Optionally mention the trailing-duplicate
   residual when closing.
2. **(#229) Thread `QueueShape` through the history layer.** That covers `Action`, `cancel_safe`, `request_safe`,
   `replace` and `insurance_*_refines`. The existing #229 asks (non-queue Actions, multi-slot, `Safe` from genesis)
   are unchanged.
3. **(#232) Expose the exact error code.** Unchanged from REVIEW-e4589eb.
4. **(ours) Indexer:** dotted-token resolution. Unchanged from REVIEW-e4589eb.

**Distinct-finding check.** No user-money flow gap. The program is unchanged and every statement moved is
equal-or-stronger at the default shape. The only remaining uncovered shape relative to 1fe22d9 is a key that reappears at a
trailing index, and the program ignores trailing accounts. No new issue.

## Files

- `proof-ledger/REVIEW-20b21d9.md` (this file).
- `proof-ledger/make_replacements.py`: new section `e4589eb..20b21d9`, with 4 re-reviewed rows (3 restored) and 7
  WEAKER reasons refreshed.
- `proof-ledger/replacements.tsv`: regenerated, with pins at 20b21d9.
