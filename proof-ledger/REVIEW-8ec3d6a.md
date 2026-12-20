# Proof-ledger review: 43e8f52 → 8ec3d6a (lean-svm a35d0e9 unchanged): Cash/Withdraw promise tightening, SPL delegate auth, Promise 11
One commit, **8ec3d6a** "P34 H1: tighten Cash/Withdraw audit promises (11/11), SPL delegate auth & Impl checks", 9 files, +718 / −341.
- **Changed:** `Core/Audit/{Cash,Withdraw,Core}` (+60 / −14), `Core/Impl/{Cash,Withdraw}` (+18 / −9), `Core/Proofs/Cash` (+617 / −233), `Proofs/Withdraw` (+19 / −84), `Proofs/Core` (+3 / −1), ZTS.
- **Unchanged:** every `Verify/` file (60,064, +0), `AuditChecker`, all program modules (`VaultOps`, `Kernels`, `Dispatch`), manifest (pin a35d0e97), docs. No `sorry` / `axiom` / `native_decide` under `Core/` at either rev (grep). **Nothing compiled here (statement-level).** 837/837 jobs, SvmAud 2123, ProgImpl 2254 and 12/12 ELFs are upstream's claims.
```
LEDGER 8ec3d6a: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (= 43e8f52; nothing re-pinned, nothing restored)
AUDIT  8ec3d6a3 a35d0e97: insurance surface 5131, P1 822, 83 promises, 72 no-witness, 3 upstream Audit/ files
UPSTREAM AUDIT_SURFACE[Percolator.Core]: Impl 330, ProgImpl 2254, Audit 360, SvmAud 2123, Proofs 5007, Abi 188 -> 0.14x / 1.14x, 11/11
CORE OPCODE COVERAGE: 5 / 21 (ops 6, 7, 8, 14, 22; promises 2+3+2+2+2), unchanged
```
My code-line recount reproduces Impl 330 (+5), Audit 360 (+35), Proofs 5007 (+314: Cash +374, Withdraw −62, Core +2) and Abi 188.

**Headline. The four 5ac4b2c custody asks that change user meaning are closed. P5 / P8 / P10 now bind the credited / debited token account to this dex (`vault.key = d0.vaultPda ∧ mint.key = d0.quoteMint`). The deposit authority is `owner ∨ (delegate = signer ∧ amt ≤ delegatedAmount)`, proved from the real `defaultCpiHandler` branch. The classic-SPL scope is written down. Op 8 has a rejects promise. Everything else on the list is open, including the P6 antecedent, sMid, the absent-key frame and the IM consumer. ZTS overstates two items: "first := 0, second := 1" did not land, and the −250L compression planned at P33 H2b shipped as −84 / +19 in PW (ZTS says −90L), with Proofs net +314 code lines.**
## 1. Open asks (Q1). AW/CA = Core/Audit/{Withdraw,Cash}, PW/PC = Core/Proofs/{Withdraw,Cash}, IC/IW = Core/Impl/{Cash,Withdraw}
- **P6 antecedent: OPEN.** `sumOpenCachedIm pData ≤ p0.totalIm.toNat →` is still at AW:89. Audit/Withdraw gained only the pins and the scope sentence.
- **P5 / P8 / P10 pins: CLOSED.** They sit at AW:48 and CA:43/100, taken from `hEv` (`hMint` / `hVault`, PW:559, PC:1134/1217), which were dropped with `_` before.
- **Delegate key + allowance: CLOSED in Core, PARTIAL overall.** CA:55-58/111-114 and both `*_refines_dispatch` statements state the new authority. `defaultCpi_spl_auth` (PC:329) peels exactly lean-svm `execSplTransfer`'s check (Runtime:1198-1203). Caveats: the promise is a sound weakening of the model's precedence (when `delegate = signer` and the allowance is short, the model rejects even an owner-signer; harmless). The Verify-layer `deposit_unified` (AbstractVaultSpecsCollateral:17) keeps the weak `splOwner ∨ splDelegateOpt = 1`. The delegate debit (allowance −amt) is not stated.
- **Token-2022 scope: CLOSED (stated)** at AW:12 and CA:14: "`defaultCpiHandler` (classic SPL Token v1) … tracks #250". It is still not generalized.
- **Op 8 rejects + NV: CLOSED.** P11 `DepositInsuranceRejectsUnsigned` (CA:126) covers unsigned or `amt = 0` ⇒ fail with `accts` unchanged. NV at CA:188 (unsigned flips; real `[depositor]` run ok). **Op 6 `amt = 0` NV: OPEN.** Both reject NVs (CA:157/188) exercise only the unsigned arm, so the `amt = 0` arms of P9 and P11 are unwitnessed.
- **sMid: OPEN, neither used nor dropped.** P5 (PW:555), the IM trace theorem (PW:2220) and P8 / P10 (PC:1131/1214) all still discard the pin / `post = midState`.
- **P8 / P10 absent-key frame: OPEN.** Only `c.accts k = some a →` (CA:65/121), still under the `tok.key = splTokenProgId →` guard. P5 has `othersNone` (AW:62).
- **Unconditional IM consumer: OPEN.** `core_compiled_trace_withdraw_im_at_current_marks` (PW:2182) and the cachedIm witness (PCCB:351) appear only at their definitions, with no `.refl` instantiation on the open fixture. **`sync_rule`: OPEN**, 0 uses (TradeCore:350).
- **Carry-forwards: all OPEN.** `AuditChecker` and the docs are byte-unchanged: reach list of 36, the clear/bind pairs, op 22 double peel, `syncLegMargins_sums` at AUDIT_CORE:146/202 and PROOFS:267, the 27 checker copies. No `.md` names any Cash promise (only ZTS does).
- **43e8f52 genesis optimizations: 0 / 5 adopted** (Verify +0).
## 2. Impl checks (Q2)
- **Op 6 / Op 8.** `checkDexVaultAndMintQuery` (IC:24) now mirrors `Kernels.checkDexVaultAndMint`: tok ∈ {SPL, T22}, `mint.owner = tok` and `vault.owner = tok`, besides the quoteMint / vaultPda checks. Refinement runs dispatch-ok ⇒ eval-ok and is proved (`checkDexVaultAndMintQuery_eval_ok_iff`, `deposit*_prefix_extract` PC:593/841 exporting `hTokP` / `hMO` / `hVO`; the 3 `requireNonDup` are left to `distinct`), so the model now accepts strictly fewer inputs, matching the compiled guard. This is a strengthening.
- **Op 7: model unchanged and laxer than Ops 6 / 8.** IW:58-61 still inlines only the mint / vault key checks, with no tok-program or owner checks, although `handleWithdrawCollateral` runs the same `checkDexVaultAndMint`. The `fields₂` put swap (IW:84-85) makes `fs₂` = [totalCapital, vaultBalance], the compiled `sub_totalCapital` / `sub_vaultBalance` order (disjoint words), with no meaning change.
- **ZTS mismatch:** both revs have `first := 1, second := 0` (IW:44). Op 6 specs still lack `(3|5, writableSpec)` (IC:53 vs :104).
- **No PUBLIC statement weakened.** P5 / P8 / P10 and both deposit NVs gained conjuncts. `AllPromises` gained 2. The refines statements only strengthened the auth (Cash) or reordered `fs₂` (Withdraw, which tracks the Impl).
## 3. Numbers, ledger, ELF (Q3-Q5)
- **Audit lines per opcode** (def bodies): Op 6 71 (P8 35, P9 7, NVs 29); Op 7 107; Op 8 72 (P10 36, P11 7, NVs 29); Op 14 28; Op 22 36.
- **Ledger:** 212 / 529, no strict restoration. `core_deposit{,Insurance}_ownerPin`: the old statement is `OwnerPin` on any `SvmState` running `handleDeposit*` (Token-2022 included). The new owner facts are extracted and then dropped (`_ _` after `hVault`, PC:1134/1217), and in any case live on the classic-SPL chain domain. They stay WEAKER. `core_withdraw_ownerPin` (backward) stays WEAKER because Op 7 Impl / P5 carry no tok / owner facts (IW:58-61); `core_dispatch_withdrawCollateral` and the constructive op 7 rows need forward existence (P5 is backward). `TypedVaultAuditSpecs.op7/op8_*` are PercolatorVault opcodes. Neither restores.
- **audit_surface.py:** `8ec3d6a3 a35d0e97 5131 822 83 72 3` → track.tsv. **Verify:** 60,064 (+0).
- **ELF unchanged by construction.** `Core.Impl` is imported only by `Core/{Audit,Proofs,Abi,Check}`, and no program module, emitter, `TypedCertified*` or manifest changed.
## 4. Optimizations (Q6; raw lines measured at 8ec3d6a; savings compile-gated)
| item | measured | est. |
|---|---|---|
| ADOPTED: write reorder deletes the `writeU8/64_mem_ne` + `writeU64_comm_mem` family and the `hFit` block (PW −84 / +19) | −65 net | done |
| ADOPTED: generic `dep_vaultLive` (27 + 3 + 3 vs 17 + 17); `dep_witness_common` 151 + `dispatch_ok_of` 88 + 110 = 349 vs 342. The 5ac4b2c dup item nets +7; the other Op 6 / Op 8 pairs (eval_ok_iff, prefix_extract, refines, promise) are still twins | −1 / +7 | ~−150 open |
| `defaultCpi_spl_auth` (PC:329-397) re-unfolds `defaultCpiHandler`. lean-svm `defaultCpiHandler_splTransferChecked_ok` (Verify/Cpi:620) promises "authorized owner or delegate" in its docstring but omits it from the statement. Add the conjunct SDK-side | 69 | ~−65 (+4 lean-svm) |
| `cash_spl_auth_of_xfer` (PC:398-592) is a 4th peel of the same TransferChecked (stackAlloc, 4 stores, `mirrorExecTransferChecked_base`). It exists only because `deposit_unified` exports the weak auth. Strengthen `eff.auth` there and reuse `hAuthSpl` (PC:931/1056) | 195 | ~−185 |
| Op 7: use `checkDexVaultAndMintQuery` instead of IW:58-61 (aligns the model, −4 Impl) | 8 | ~−4 |
| Carry: 43e8f52 genesis (~−390), `hSv{Cpi,Prog,Priv,Lens}` restating midState (36, ~−30), the `prefix_extract` re-peel (~−250) | — | open |
## 5. Suggested #247 comment (Q7)
> **8ec3d6a** (statement-level, not compiled here). **Closed:** the vault / mint pins in P5 / P8 / P10; the full delegate authority in P8 / P10 (from the real `defaultCpiHandler` branch); the classic-SPL scope sentence; Op 8 P11 + NV; token legs in the P8 / P10 NVs; the Op 6 / 8 Impl now mirrors `checkDexVaultAndMint`. Ledger 212 / 529, Verify +0, coverage 5 / 21 (11 / 11), ELF unchanged by construction. **ZTS:** "first := 0, second := 1" did not land (IW:44), only the put order changed; the planned −250L shipped as PW −84 / +19 (ZTS: −90L), Proofs net +314 code lines (Cash +374). **Open:**
> - (1) P6 antecedent (AW:89).
> - (2) sMid is still discarded (PW:555/2220, PC:1131/1214): use it or drop it.
> - (3) P8 / P10 absent-key frame (CA:65/121), and the `tok` guard is redundant now that Impl has tok ∈ {SPL, T22} and `defaultCpiHandler` rejects T22.
> - (4) `amt = 0` NVs for P9 / P11. (5) Op 7 Impl lacks the tok / owner checks Op 6 / 8 got (IW:58); Op 6 specs lack `(3|5, writableSpec)`.
> - (6) Export the extracted `mint.owner = vault.owner = tok` (PC:1134/1217) in P8 / P10 (+2 each); P5 after (5). (7) IM theorem (PW:2182) has 0 consumers; `sync_rule` 0 uses; carry-forward reach list 36, clear / bind, op 22 double peel, doc cites, 27 checker copies; `deposit_unified` still weak (AVSC:17).
> - **Optimization (~−250):** add the owner-or-delegate conjunct to lean-svm `defaultCpiHandler_splTransferChecked_ok` (its docstring already claims it), which deletes `defaultCpi_spl_auth` (69), and strengthen `deposit_unified`'s auth, which deletes the 4th TransferChecked peel `cash_spl_auth_of_xfer` (195). The 43e8f52 genesis items (~−390) are open.
> - **Next, from the owner's review lead:** "Next, please port Op 12 Liquidate (with the bankrupt settle / ADL / fronting) on the real dispatch before the easier ops, the fail-fast for the riskiest promises: liquidation only below MM at a fresh mark, bucket solvency through the bankrupt branch, and a user-facing bound on the winner haircut."

Files: this review; `make_replacements.py` (comment section 43e8f52..8ec3d6a, no rows); `audit-surface/track.tsv` +1 row.
