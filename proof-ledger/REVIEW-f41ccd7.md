# Proof-ledger review: 8ec3d6a → f41ccd7 (lean-svm a35d0e9 unchanged): concrete genesis + trace Withdraw-IM witnesses, SPL delegate precedence
One commit, **f41ccd7** "P34 H2a: concrete genesis & trace Withdraw-IM witnesses + Cash SPL delegate precedence", 6 files, +334 / −69 (ZTS's +333 / −69 Lean matches numstat).
- **Changed:** `PromiseCoreCompiledBridge` (+154 / −18), `AbstractSimpleSpecs` (+25 / −6: `splBalance = 0` export), `Core/Proofs/Withdraw` (+92, appended), `Core/Proofs/Cash` (+50 / −39), `Core/Audit/Cash` (+12 / −6), ZTS.
- **Unchanged:** `Core/{Impl,Abi}`, `Core/Audit/{Withdraw,Core}`, `AuditChecker`, `TypedChainComposition`, every program module, `TypedCertified*`, manifest (pin a35d0e97). No `sorry` / `axiom` / `native_decide` added (the new runs are `decide +kernel`). **Nothing compiled here (statement-level).**
```
LEDGER f41ccd7 before: 19 same, 0 changed, 5 missing-unreviewed, 207 ok, 529 WEAKER   (5 rows restored at 43e8f52, both genesis pins moved)
LEDGER f41ccd7 after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (re-pinned, EQUIVALENT kept, + concrete-witness pin)
AUDIT  f41ccd79 a35d0e97: insurance surface 5131, P1 822, 83 promises, 72 no-witness, 3 upstream Audit/ files
UPSTREAM AUDIT_SURFACE[Percolator.Core]: Impl 330, ProgImpl 2254, Audit 364, SvmAud 2123, Proofs 5103, Abi 188 -> 0.14x / 1.14x, 11/11
CORE OPCODE COVERAGE: 5 / 21 (ops 6, 7, 8, 14, 22; 11 promises), unchanged
```
My code-line recount reproduces Impl 330, Audit 364 (+4), Proofs 5103 (+96), Abi 188. Verify **60,064 → 60,219 (+155 raw**; code 53,900 → 54,033).

**Headline. All three #245 asks from REVIEW-43e8f52 §7 are closed: a classic-SPL genesis witness on the real `Core.dispatch`, `vaultBal c1 = 0` discharged, and the `type_of%` conjuncts spelled out. Both genesis statements got strictly stronger, so the 5 rows are re-pinned EQUIVALENT. The unconditional IM theorem has its first consumer, in the form we asked for (`.refl` on `concreteTypedWorld.Inv openChain`), but the open leg is not in the statement. P6 keeps its antecedent. The delegate authority now matches the model's precedence exactly (a strengthening). Every other #247 item is open.**
## 1. The 5 missing rows (Q1): re-pinned, EQUIVALENT kept
- **Rows:** `vault_never_insolvent`, `no_unauthorized_outflow`, `bounty_not_claimable`, `programAgaveTrace_vault_never_insolvent`, `core_entrypoint_protocol`. All are stale because both genesis pins changed: `initDex_establishes_globalInv` a8ef93dc → 3b96e6bc, `genesis_initDex_trace_globalInv` be3ccced → 9f7e0e1f.
- **Stronger, not weaker.** The premises are byte-identical. `initDex_establishes_globalInv` (PCCB:407) concludes `w.Inv c1 ∧ w.vaultBal c1 = 0 ∧ (metas[2] ≠ nativeMint → splAmount = 0 ∧ splBal c1 = 0)`.
- **The trace theorem (PCCB:689)** replaces the two `type_of%` conjuncts with explicit ones: all 3 `vault_never_insolvent` facts at `c1`, the telescope, `recUnauth = 0`, and the **unconditional** `recAuth + liabilities cN ≤ recIn`. It also gains `vaultBal c1 = 0` / `splAmount`. The one old bounty conjunct dropped as `_` (`recAuth + vaultBal cN ≤ recIn + vaultBal c1`, TCC:719) follows from the unconditional bound, `liabilities = vaultBal` and `vaultBal c1 = 0`. The old `vaultBal c0 = 0 →` clause is implied.
- **Pins:** prior pins plus `genesis_initDex_concrete_witness` (fp ca08fc1d). `replacements.tsv` diff (with `reviewed_at` masked): exactly these 5 rows. The conjuncts are now checker-visible; `w.Inv` is still not followed.
## 2. Genesis witness (Q2): CLOSED
- **`genesis_initDex_concrete_witness` (PCCB:792).** The pre-genesis DB is `mkChain` [zeroed program-owned rent-exempt dex, system payer funded for 0 + 165 B, `Core.Abi.abiMintAcct` (owner `splTokenProgId`)], with no vault account (`c0.accts vaultKey = none` is exported) and no markets or portfolios.
- **The run.** Real `Core.dispatch` Op 0 on `serializeTx` (`defaultCpiHandler`), via `decide +kernel` on a Bool (PCCB:756-776). It instantiates `initDex_establishes_globalInv` with the full premise set at PCCB:822: bounds, op, run, `metas[0]` / `metas[3]` by `rfl`, funded, `hNoMkt` / `hNoPfl`.
- **Exports:** `concreteTypedWorld.Inv c1`, `vaultBal c1 = 0`, `splAmount = 0`, `splBal c1 = 0`. The native-mint guard is discharged. **The bounty clause is discharged:** `vaultBal c1 = 0` is unconditional and is consumed in the trace theorem.
- **Nits.** The witness statement leaves out the `metas[0]` / `metas[3]` / funded premises; they are discharged in the proof term only. The mint fixture holds 1 lamport, which the model does not check.
## 3. Trace Withdraw-IM witness (Q3): delivered as asked, one gap
- **What it is.** `core_compiled_trace_withdraw_im_concrete_witness` (PW:2305) instantiates `core_compiled_trace_withdraw_im_at_current_marks` (PW:2340) on `TypedChainTrace.refl openChain` + `openChain_inv` (PW:2256, a new static `w.Inv` proof on the 6-account `openWithdrawAccts`) + `open_dispatch_ok`. That is exactly the 43e8f52 ask. A genesis → … → op 7 trace would be an optional follow-up.
- **The open leg is in the proof term, not in the statement.** `openPflAcct` has leg 0 non-flat with `cachedIm = totalIm = 500k`, but the conclusion exports no `isOpenLeg … = true` and no `0 < p0.totalIm`. A flat portfolio would satisfy the stated conclusion.
- **P6: still has the antecedent** (`sumOpenCachedIm pData ≤ p0.totalIm.toNat →`, AW:89; Audit/Withdraw is byte-unchanged). The unconditional form exists only at trace level. Together with genesis it gives unconditional IM at every reachable state, but that is composition, not stated.
## 4. Delegate precedence (Q4): exact match, a strengthening
- CA:55-61 / 114-120 and both `*_refines_dispatch` now state `(splOwner = k ∧ (delOpt ≠ 1 ∨ delegate ≠ k)) ∨ (delOpt = 1 ∧ delegate = k ∧ amt ≤ delegatedAmount)`. That is exactly lean-svm Runtime:1202-1203 `if delOpt == 1 && delegate = auth then amt ≤ delAmt else isOwner` (= SPL Token v1 `process_transfer`), proved from `defaultCpiHandler` (`defaultCpi_spl_auth` PC:329).
- It implies the 8ec3d6a form, so it is strictly stronger and no promise is weakened. The REVIEW-8ec3d6a "slightly weaker but sound" note is closed. Still open: the delegate debit (allowance − amt) is unstated, and `deposit_unified` (AVSC:17) keeps the weak auth.
## 5. Other REVIEW-8ec3d6a §5 items (Q5)
- **CLOSED:** IM theorem consumer (open leg not stated, §3).
- **OPEN:** P6 antecedent (AW:89). sMid discarded (PW:555/2220, PC:1142/1225). P8 / P10 absent-key frame plus the redundant `tok` guard (CA:69/128). `amt = 0` NVs for P9 / P11 (CA:163/194 exercise only the unsigned arm). Op 7 Impl lacks tok / owner checks (IW:58). Op 6 specs lack `(3|5, writableSpec)`. Extracted `mint.owner = vault.owner = tok` still dropped (PC:1145/1228). `sync_rule` 0 uses (TradeCore:350). Carry-forwards (reach list 36, clear/bind, op 22 double peel, doc cites, 27 checker copies). The `defaultCpi_spl_auth` / `cash_spl_auth_of_xfer` optimizations are not adopted (77 and 194 lines now). The Op 12 Liquidate ask is not started.
## 6. Numbers / ELF (Q6, Q7)
- Ledger **212 ok / 529 WEAKER** (+5 re-pinned). Coverage 5 / 21. `audit_surface.py`: `f41ccd79 a35d0e97 5131 822 83 72 3` → track.tsv. Verify +155. **ELF unchanged by construction:** only `Core/{Audit,Proofs}` (not emitted) and Verify files changed. No program module, emitter, `TypedCertified*` or manifest change.
## 7. Optimizations (Q8; raw lines measured at f41ccd7; savings compile-gated)
| item | measured | est. |
|---|---|---|
| `open_dispatch_ok_of` (PW:1772-1967, one decl) hand-peels one fixture with one use. The new `genDispatchOk` pattern (Bool + `decide +kernel` + `cases`, PCCB:756-776) does the same for a 4-CPI InitDex. The Cash `dep_witness_common` / `dep*_dispatch_ok_of` (PC:1451-1800) may fold the same way. Gate: kernel time on an Op 7 run with a PDA-signed CPI | 196 (+~330 Cash) | ~−180 (+~−300) |
| `openChain_inv` (PW:2256-2299) re-proves `hPflFz` / `hPflEx` (~18) from `globalInv_nonzero_cachedIm_witness` (PCCB:358-395; 3-account `imWitDb` vs 6-account `openChain`). Once the new witness states the open leg, delete the old witness + `imWitDb` | 44 + 52 | ~−18 / ~−55 |
| `List.mem_of_find?_eq_some ha` + `rcases` over `mkChain` lists at 13 sites (PCCB 4, PW 6, PC 2, P6Prog 1). Use one `mkChain_forall` lemma | ~70 | ~−40 |
| The vault amount is transported twice again (ASS `hBalEq` 6, PCCB `hVAmt` / `hAmtEq` 7), part of the 43e8f52 double-transport item | 13 | ~−8 |
| Carry: 43e8f52 genesis (~−390), the 8ec3d6a spl_auth pair (~−250), `prefix_extract` re-peel (~−250) | — | open |
## 8. Suggested comments (Q9)
> **#245:** Thanks, all three asks are met (statement-level). `genesis_initDex_concrete_witness` runs real `Core.dispatch` Op 0 (`defaultCpiHandler`) from a pre-genesis DB with no vault and instantiates `initDex_establishes_globalInv`. `vaultBal c1 = 0` is discharged, so the bounty bound is unconditional. The `type_of%` conjuncts are spelled out. Both statements are strictly stronger, and the 5 restored rows are re-pinned EQUIVALENT (212 / 529). Nit: also state `metas[0]` / `metas[3]` / funded in the witness's statement.
> **#247: f41ccd7.** **Closed:** the delegate precedence now matches Runtime:1202-1203 exactly (a strengthening); the IM theorem has a consumer. **Open:**
> - (1) The IM witness statement exports no open leg (it is only in the proof term): add `isOpenLeg (legAt pAcct.data 0) = true` / `0 < p0.totalIm`. Then `globalInv_nonzero_cachedIm_witness` + `imWitDb` are subsumed and can go.
> - (2) P6 antecedent (AW:89): state P6 unconditionally, or add the trace form to `AllPromises`.
> - (3) sMid (PW:555/2220, PC:1142/1225). (4) Absent-key frame + redundant `tok` guard (CA:69/128). (5) `amt = 0` NVs (P9 / P11).
> - (6) Op 7 Impl tok / owner checks (IW:58); Op 6 `writableSpec`. (7) Export `mint.owner = vault.owner = tok` (PC:1145/1228). (8) Delegate debit; `deposit_unified` auth (AVSC:17).
> - (9) `sync_rule`, the carry-forwards, and the Op 12 Liquidate port (the owner's fail-fast ask; coverage is still 5 / 21).
> - **Optimizations:** replace `open_dispatch_ok_of` (196) with the new `decide +kernel` Bool pattern (~−180, maybe ~−300 more in Cash); share the `openChain_inv` / cachedIm-witness `Inv` proof (~−35); one `mkChain_forall` lemma for 13 sites (~−40); the spl_auth pair (~−250) and 43e8f52 genesis (~−390) are still open.

Files: this review; `make_replacements.py` (section 8ec3d6a..f41ccd7: 5 rows re-pinned EQUIVALENT + witness pin); `replacements.tsv` (regenerated at f41ccd7); `audit-surface/track.tsv` +1 row.
