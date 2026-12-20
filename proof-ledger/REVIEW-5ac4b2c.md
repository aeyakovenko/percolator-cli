# Proof-ledger review: a4a1389 → 5ac4b2c (lean-svm 2b23f06 unchanged): Op 6 / Op 8 cash deposits on real Core.dispatch, Op 7 sMid pin
One commit, **5ac4b2c** "Port Core Op 6 DepositCollateral & Op 8 DepositInsurance on real Core.dispatch (promises=10/10) and close P32 Astra sMid pin (ZTS P33 H1)", 11 files, +2,129 / −25.
- **New:** `Core/{Impl,Audit,Proofs}/Cash` (158 / 157 / 1,533 raw lines), 4 Abi `#guard`s and 3 Fixtures decls. **Changed:** `Proofs/Withdraw` (+207 / −17, the sMid pin), `Proofs/Core` (wiring + header), `Audit/Core` (`AllPromises` +6), `Check` (+3 imports), and `AuditChecker` (−1, the duplicate `Core.Kernels`).
- **Unchanged:** every `Verify/` file (59,237, +0), all program modules, `Dispatch`, lakefile/manifest (pin 2b23f06) and `svm-runner`. **Nothing compiled here (statement-level).** 835/835 jobs, axioms, SvmAud 2121 and "12/12 byte-identical" are upstream's claims.
```
LEDGER 5ac4b2c: 19 same, 0 changed, 0 missing-unreviewed, 207 ok, 534 WEAKER   (nothing re-pinned, nothing restored)
AUDIT  5ac4b2cf 2b23f06d: insurance surface 5131, P1 822, 83 promises, 72 no-witness, 3 upstream Audit/ files
UPSTREAM AUDIT_SURFACE[Percolator.Core]: Impl 325, ProgImpl 2254, Audit 314, SvmAud 2121, Proofs 4675, Abi 188 -> 0.12x / 1.12x, 10/10
CORE OPCODE COVERAGE: 5 / 21 (ops 6, 7, 8, 14, 22; promises 2+3+1+2+2), was 3 / 21 at a4a1389
```
My recount (code lines) reproduces Impl 325 (+118 Cash), Audit 314 (+120 Cash, +3 Core), Proofs 4675 (Cash 1456, Withdraw +183, Core +7) and Abi 188 (+39). ProgImpl and SvmAud are upstream's figures (SvmAud +2 at an unchanged pin).

**Headline. The three promises are real backward theorems over `executeChainTxn … Core.dispatch`. Their premises are pre-state only, and each witness is an actual successful 40,000 deposit. But they are classic-SPL-only twice over, and they never tie the credited token account to the dex: `vault.key = d0.vaultPda` and `mint.key = d0.quoteMint` are checked, extracted (`hEv`, Cash:824/907) and then dropped with `_`. So "vault +amt" is about the 6th meta (P5 has the same hole). The delegate disjunct binds neither the delegate key nor the allowance. The sMid pin is partial and has 0 consumers. Of the open #247 items, only N4 (duplicate `Kernels`) and the stale PC:12 / PW:14 headers are closed.**
## 1. Op 6 / Op 8 promises (Q1). CA = Core/Audit/Cash.lean
- **Premises, all pre-state:** `LocalTxSetup`, `VaultLive`, the op byte, `coreOk = true`, and `pid ≠ splToken2022ProgId`. The last restricts the *Percolator* program id, not the token program.
- **P8 `DepositCollateralBooksAndOwner` (CA:29):** `0 < amt`, `p0.dex = dex.key`, `owner.key ∈ sg`, 3 no-wrap bounds, exact Dex {vaultBalance, totalCapital} +amt and `capital +amt`, 8 legs untouched, and `dexSolvent d0 → dexSolvent d'`. No `p0.owner = owner.key`: the permissionless top-up is by design (ZTS P33), but "Owner" here means the source-token owner.
- **P10 (CA:79):** the same shape with {vaultBalance, totalInsurance}, `Market.insurance +amt` and status ∈ {ACTIVE, WINDDOWN}. **P9 (CA:64):** unsigned or `amt = 0` ⇒ fail with `accts` unchanged. **Op 8 has no rejects promise.**
- **SPL leg:** srcTok −amt (`amt ≤ bal`), vault +amt (no-wrap), and a frame on every other **existing** key (absent keys unframed, as in P5). All of it sits under `tok.key = splTokenProgId →` (CA:50/101).
- **Token-2022 (#250): classic SPL only.** `coreOk`/`runCore` hard-wire `serializeTx` = `defaultCpiHandler`. That handler returns `(1, mem)` for any non-system / non-SPL-v1 program (lean-svm@2b23f06 Runtime:1468) and accepts only 165-byte token accounts (:1177). So no Token-2022 or 170-byte-ATA deposit reaches `coreOk = true`, and even the unguarded books conjuncts are vacuous there (by inspection: no upstream theorem states it for TransferChecked). The `tok` guard is therefore redundant: deriving `tok = SPL` would make the SPL clauses unconditional, but still classic-SPL by construction.
- **New gaps:**
  - (a) No `vault.key = d0.vaultPda ∧ mint.key = d0.quoteMint` in P5 / P8 / P10, so books +amt and vault +amt are not shown to be the same vault (+2 lines each, data already held).
  - (b) Authority `splOwner = owner.key ∨ splDelegateOpt = 1` accepts any signer once *some* delegate is set, while the model checks `delegate = auth ∧ delegatedAmount ≥ amt` (Runtime:1201, `execSplTransfer`, used by TransferChecked :1317).
  - (c) `dexSolvent` (Impl/Withdraw:165) is books-only (5 buckets ≤ `vaultBalance`, no `splAmount`).
  - (d) The Op 6 Impl spec omits `(3|5, writableSpec)`, which Op 8 has (Impl/Cash:38 vs :92).
## 2. Witnesses (Q2)
All 3 NVs pin the op byte (`deposit*Ix 40_000`), `LocalTxSetup`, `VaultLive` and `pid ≠ T22`. `coreOk = true` comes from a constructive dispatch walk (`dep{Col,Ins}_dispatch_ok_of`, Cash:1095/1262) in which the srcTok owner signs: a real deposit via the owner path, not the delegate path. The proofs instantiate the paired `_proved`, so pairing is semantic inside the proof. The checker still pairs by name (`Witnessed`: 0 uses in Core). The NV statements restate books + solvency only, with no debit / credit / authority / frame (the same gap as the op 7 NV). `RejectsUnsignedNV` shows the signature alone flips the result. There is no NV for the Op 6 `amt = 0` arm, and the Abi `#guard`s check books, not token balances.
## 3. "close P32 Astra sMid" (Q3): PARTIAL
`withdrawCollateral_handler_refines_dispatch` (PW:487) now pins `sCpi` to `midState … fs₁ fs₂` on memory ≥ `STACK_MEM_HI`, plus `cpiHandler`, `callerProgramId`, `callerSlotPrivileges` and `callerSlotOrigDataLens`. Stack memory, `stackSp`, logs, clock, `returnData` and `txDataAllocated` stay free. There is no bare `∃ sMid` left in Core. But P5 (PW:616), P7 (:675) and the unconditional IM theorem (:2267) all discard the pin (`_`), so N2 is open and +183 code lines heavier. Ops 6 / 8 get an exact `post = midState … sCpi`, which P8 / P10 (Cash:822/905) leave unused too.
## 4. Prior #247 items (Q4): all OPEN except N4 + the two stale headers
- (1) P6 antecedent AW:80/125. `core_compiled_trace_withdraw_im_at_current_marks` (PW:2229) still appears only at its definition.
- (2) P5 is SPL-only, and now P8 / P10 are too. (3) Witnesses are name-paired: `∃ n, n = n` passes, and there are no new negative fixtures.
- (4) Reach list of 36 (only the duplicate `Kernels` is gone, AC:107-113); clear/bind pairs (PC:375/401, 650/705); op 22 double peel (PC:468/563); DEAD reports `logInfo` only; `syncLegMargins_sums` (AKS:630) still cited at AUDIT_CORE:146/202 and PROOFS:267; aee6d71 (b) `debit_rule` (TC:363), (c), (d) `lockSum_{move,congr}` (Trade:60/71); `foldl_ite` dup (PW:1211 vs :2189). (5) The 27 re-declared `Svm.Checker` helpers are unchanged. No doc names the new Audit/Cash promises.
## 5. Ledger / numbers / ELF (Q5-Q7)
- **Ledger:** 207 / 534, unchanged. **No strict restoration** (all 10 deposit-named rows checked; the 4 other WEAKER ones are PercolatorVault / Token-2022 trace stories). The op 6 / op 8 rows `TypedTokenOwnerPin.core_deposit{,Insurance}_ownerPin` (WEAKER, S12) need `OwnerPin` (`tok.key = mint.owner = vault.owner`), which is absent from P8 / P10; S12's LOST (Token-2022 trace preservation) is untouched. `handleDepositCollateral_{complete,spec}` were already OK, and `pureDeposit*` are MODEL-DROPPED.
- **Verify:** 59,237 (+0). **audit_surface.py:** `5ac4b2cf 2b23f06d 5131 822 83 72 3` → track.tsv (Audit files 2 → 3). **Core coverage 5 / 21.** No promise for ops 0, 2, 4, 5, 9-13, 16, 17, 19, 21, 23-25.
- **ELF unchanged by construction:** `git diff a4a1389 5ac4b2c` is empty over `Verify/`, the program modules, `Dispatch`, lakefile/manifest, `svm-runner` and `scripts`.
## 6. Optimizations (Q8; raw lines measured from spans; savings compile-gated)
| item | measured | est. |
|---|---|---|
| Op 6 / Op 8 proof pairs, diff-identical lines: eval_ok_iff 50, prefix_extract 64, refines 40, promise 36, dispatch_ok_of 111 | **301 dup** | ~−200 (one cash-transfer kit, parametric in slots/fields) |
| `*_prefix_extract` (147 + 173) re-peel what `handleDeposit*_{complete,gen}_noWrap` already peel (refines call both; op 7 likewise) | 320 | ~−250 if Verify exports `hXfer` + post shape |
| Core/Proofs/Common: `dispatch_op{6,7,8}_eq` (10+10+11); `cash_withFrame_empty` / `cash_vaultLive_to_transferFunds` = PW:144/149 verbatim; 5 `hSuc` blocks (10 each); 3 `vaultLive` fixture proofs (17+17+18) | 133 | ~−100 |
| sMid pin: `writeU64_mem_ne` (27) = `LeanSVM.CPI.mem_writeU64_outside_nat` verbatim, after which `writeU8_mem_ne` (4) is dead; `writeU{8,64}_mem_congr` (13) = QueryMultiUpdate:130 privates; `hSv{Cpi,Prog,Priv,Lens}` restate the 7-line midState term (36) | 80 | ~−70 (−180 by dropping the unconsumed pin) |
| SPL clause written 6× (AW P5, CA P8/P10, 3 refinements, ~10 each) → one Impl `SplLegs` (N3) | ~60 | ~−50 |
| `dep{Dex,Pfl,Vault,Src}Acct` (Cash:948-952) restate `depColAccts`, which is `flatWithdrawAccts` with srcTok 200,000 | 9 | ~−8 |
## 7. Suggested #247 comment (Q9)
> **5ac4b2c** (statement-level, not compiled here). Op 6 / Op 8 are real backward promises over `executeChainTxn … Core.dispatch`, with pre-state premises and witnesses that are actual successful 40,000 deposits. Core coverage 3 → **5 / 21** opcodes. Ledger 207 / 534 unchanged, Verify +0, ELF unchanged by construction. **Asks:**
> - (1) Add `vault.key = d0.vaultPda ∧ mint.key = d0.quoteMint` to P5 / P8 / P10. It is already in `hEv` (Cash:824/907) and dropped; without it "vault +amt" is about the 6th meta, not this dex's vault.
> - (2) Authority `splOwner = owner ∨ splDelegateOpt = 1` should be `∨ (delegate = owner ∧ delegatedAmount ≥ amt)` (lean-svm Runtime:1201).
> - (3) Like P5, the deposit promises are classic-SPL-only: `defaultCpiHandler` rejects Token-2022 and 170-byte ATAs (Runtime:1468/1177), so #250 §2-3 apply unchanged. Say so in the Audit docstrings, or generalize `coreOk` over a Token-2022 handler.
> - (4) Op 8 has no rejects promise; the Op 6 `amt = 0` arm has no NV; the NVs omit the token legs. (5) The sMid pin (PW:487) has 0 consumers (PW:616/675/2267 `_`). Make it load-bearing or drop it (~−180).
> - (6) Still open: P6 antecedent (AW:80), name-paired witnesses, reach list of 36, clear/bind pairs, op 22 double peel, `syncLegMargins_sums` docs, aee6d71 (b)-(e), 27 checker copies.
> - (7) Optimization: ~300 diff-identical Op 6 / Op 8 lines, a third handler peel (`*_prefix_extract`, 320 lines), and `writeU64_mem_ne` = `CPI.mem_writeU64_outside_nat`.

Files: this review; `make_replacements.py` (comment section a4a1389..5ac4b2c, no rows); `audit-surface/track.tsv` +1 row.
