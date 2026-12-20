# Proof-ledger review: f41ccd7 → aa0c6af (lean-svm a35d0e9 unchanged): Core BufferAndIns, Ops 9 / 21 / 24 / 25
One commit, **aa0c6af** "P35 H1: merge Core BufferAndIns", 13 files, +2739 / −41.
- **Added:** `Core/Audit/BufferAndIns` (AB, 439 raw), `Core/Proofs/BufferAndIns` (PB, 2090), `Core/Abi/BufferAndIns` (155, 13 `#guard`s on the real entrypoint).
- **Changed:** `splV1AuthOk` hoisted into `Audit/Withdraw` and used by `Audit/Cash` (no change in meaning); `amountIx` hoisted into `Impl/Withdraw` (Impl −4); `Fixtures.openUserTokAcct`; `AllPromises` is now `@[irreducible]` with +16 conjuncts; `Check` imports.
- **Unchanged:** every Verify file, every program module (`VaultOps` / `Dispatch` / `Kernels`), `AuditChecker`, manifest. No `sorry` / `axiom` / `native_decide` added (53 `decide +kernel`). **Nothing compiled here (statement-level).**
```
LEDGER aa0c6af: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (unchanged; no strict restore, §5)
AUDIT  aa0c6aff a35d0e97: insurance surface 5131, P1 822, 83 promises, 72 no-witness, 4 upstream Audit/ files
UPSTREAM AUDIT_SURFACE[Percolator.Core]: Impl 326, ProgImpl 2254, Audit 720, SvmAud 2123, Proofs 7094, Abi 285 -> 0.28x / 1.28x, 19/19
CORE OPCODE COVERAGE: 9 / 21 (ops 6, 7, 8, 9, 14, 21, 22, 24, 25; 19 promises + 19 witnesses)
```
My recount reproduces Impl 326, Audit 720, Proofs 7094 and Abi 285. ProgImpl and SvmAud are as ZTS reports them (unchanged). Verify **+0** (60,219).

**Headline. Four vault ops now have promises directly over the real `executeChainTxn … Core.dispatch`. Each has a books / auth / solvency promise, a rejects promise and a run witness that includes the token legs. They follow the P5 style, not P8 / P10: an unconditional `others` + `othersNone` frame, and `mint.owner = vault.owner = tok` exported. That closes those two items for the new ops; Cash still lacks both. They have no `Impl/` mirror, so Audit doubled (+356, 89 lines per op) while Impl went down. Op 9 ≡ Op 25 modulo field names, and PB re-derives Cash's SPL-auth pair (321 lines). Op 12 Liquidate, the owner's fail-fast ask, is not started. Every other #247 item is open.**
## 1. Promises (Q1)
- **Ops:** 9 `WithdrawInsurance` (AB:73), 24 `DepositBuffer` (AB:130), 25 `WithdrawBuffer` (AB:190), 21 `ClaimReward` (AB:247). Rejects at AB:112/173/229/287.
- **Premises (pre-state + success only):** `LocalTxSetup`, `VaultLive`, `pid ≠ T22`, op byte, `coreOk`.
- **Authorization.** Op 9 / 25 / 21 require the market's stored authority to be non-zero, equal to slot 2, and a signer in `sg` (`insuranceAuth` / `bufferAuth` / `rewardRecipient`). Op 24 is any signer, with status ∈ {ACTIVE, WINDDOWN} and `splV1AuthOk` on `srcTok`.
- **Books.** `m0.dex = dex.key`. The whole-struct `Dex` / `Market` record updates are exact (`vaultBalance` / `totalInsurance` | `totalBuffer` | `totalRewards`; `insurance` | `buffer` | `rewardAccrued`). The no-underflow and no-wrap bounds are exported. Op 21 states the claim-all rule (`reqAmt = 0 → rewardAccrued`). Each op preserves the 5-bucket `dexSolvent` (capital + insurance + residual + rewards + buffer ≤ vault) as a step implication.
- **Token side.** The vault / mint pins (`vaultPda` / `quoteMint`) and the tok-program owner pins are stated. Under classic SPL: the vault debit and dest credit (or src debit and vault credit), plus full equality of all other accounts. The Token-2022 scope is stated (AB:16, #250).
- **Rejects:** unsigned, zero or wrong authority, `amt = 0`, over the balance; Op 24: unsigned, bad status, `amt = 0`. Not promised: wrong vault / mint / tok and the dest = vault alias (they follow by contraposition from the success promise, but without a `c.accts` frame), and `ix.size < 9`. Core has **no delay or status gate** on Op 9 / 25 (docstring: "at ANY time"), so none can be promised.
- **InsuranceModule link: naming only.** The witness uses `InsuranceModule.poolWithdrawOp 0/1` as the op byte (PB:1119). The deployed `insuranceAuth` / `bufferAuth` is the module PDA, but these promises cover top-level calls. The CPI path is Verify's `withdraw_cpi_settled` (PromiseInsBufWithdrawCpi:1839, untouched). Neither statement references the other. So the success promise and its NV (authority `abiWOwnerKey`) describe a top-level path; the live path is the CPI one. Possible ask: have `withdraw_cpi_settled` consume these promises.
## 2. Witnesses (Q2)
- **Fixture:** one shared `bufInsChain` (PB:944; auth = depositor = `abiWOwnerKey`, ACTIVE, amt 40k, classic SPL), so the token legs are exercised.
- **Books NVs** pin the op byte, `LocalTxSetup`, `VaultLive`, `pid ≠ T22` and `coreOk = true`, and export the books, the SPL debit / credit and post-state `dexSolvent`. That inhabits the whole premise set, and the pairing is semantic.
- **Reject NVs** (AB:324…) pair `coreOk [] = false ∧ accts = c.accts` with `coreOk [auth] = true` on the same fixture. Only the **unsigned arm** is witnessed as a theorem. The `#guard`s (Abi:58-145) add wrong authority (Op 9, Op 21), bad status (Op 24) and over-buffer (Op 25), plus a happy-path guard for Op 21 claim-all. **No witness of any kind** exists for zero authority, `amt = 0`, over-insurance (Op 9), wrong authority on Op 25, or over-accrued (Op 21).
## 3. REVIEW-f41ccd7 items (Q3)
- **Closed for the new ops only:** the absent-key frame (AB:98) and the owner = tok export (AB:87). For P8 / P10 both remain **OPEN**: CA:63/116 is still `some a` under the tok guard, and the owners are dropped at PC:1145/1228.
- **OPEN, unchanged:** IM witness open leg (PW byte-unchanged); P6 antecedent (now AW:95); sMid (PW:555/2220, PC:1142/1225; the new ops use no `midState`); Op 7 Impl tok / owner (IW:58) and Op 6 `writableSpec`; `sync_rule` 0 uses; the carry-forwards; #245 nit (PCCB unchanged).
- **Propagated to 4 more promises:** the redundant `tok` guard; delegate debit unstated (now Op 24, AB:162); `deposit_unified`'s weak auth bypassed (PB:680 takes only the Dex read), at the cost of the 321-line re-derivation (§6); `amt = 0` / arm NVs (§2).
- **Op 12 Liquidate: NOT STARTED.** The easy vault wave shipped instead, against the owner's "before the easier ops". 12 ops remain: 0, 2, 4, 5, 10, 11, 12, 13, 16, 17, 19, 23.
## 4. Audit LOC (Q4, primary metric)
- **Audit 364 → 720 (+356).** AB is 354: promises 196, NVs 116, metas / ix constructors 24 (in Audit/, whereas Ops 6 / 8 keep theirs in Impl/), bundle / header 18. Also Core +9, Withdraw +3, Cash −10.
- **Impl 330 → 326.** That gives **89 audit lines per new op**, against 73 per op before (364 / 5).
- **The ratio changed meaning.** The 0.14x → 0.28x jump is Audit growing with no Impl mirror: the new promises go through the Verify `_gen` specs straight to `runCore`. So there are now two architectures: Impl-mirror (Ops 6 / 7 / 8) and direct (9 / 21 / 24 / 25).
- **Proofs** +1991 (PB 1985). **Abi** +97.
## 5. AUDIT.md (Q5), ledger (Q6), ELF (Q7)
- **AUDIT.md: not started.** There is no `Core/AUDIT.md`. The top-level `AUDIT_CORE.md` (452 lines) and the README's "audit it top-down" table (Verify layers 0-3) were last touched at a81980f, and neither mentions `Core/Audit`, `AllPromises` or `audit_complete` (0 hits): no promise table, no Rust primer, no Impl checklist. Nothing generates it; `#core_audit_report` exists but writes no file. The owner's checklist item 2 ("check Impl/ by hand") needs a decision now that 4 / 9 ops have no Impl.
- **Ledger: no strict restore.** `core_{withdrawInsurance,depositBuffer,withdrawBuffer,claimReward}_ownerPin` (1fe22d9 TypedTokenOwnerPin:71-125) held for any handler run on any `SvmState`, Token-2022 included. The new promises state the same owner equalities, but only on `serializeTx` + `defaultCpiHandler` + `VaultLive`: PARTIAL.
- **`compiled_{deposit,withdraw}Buffer_counter_frame`** (`cumBadDebtPaid` unchanged) held for any `CpiPolicyAgave` handler, with no `VaultLive`: PARTIAL. A Verify corollary of `handle{Deposit,Withdraw}Buffer_gen` is still PARTIAL: their `funds : TransferFunds` premise (AVSC:203-223) is the same `VaultLive` restriction.
- **ELF unchanged by construction.** No program module, emitter, `TypedCertified*` or manifest changed. Impl and Fixtures are not emitted. ZTS reports 12/12.
## 6. Optimizations (Q8; code lines measured at aa0c6af; savings compile-gated)
| item | measured | est. |
|---|---|---|
| PB:160-483 `defaultCpiHandler_splTransferChecked_tight_auth` + `tokenTransferChecked_tight_auth` restate PC:328-599 `defaultCpi_spl_auth` + `cash_spl_auth_of_xfer`: same conclusion; `withFrame .empty (sPreCpi defaultCpiHandler)` is `serializeTx` by `rfl` (PB:116). Share one copy, or add the lean-svm `splTransferChecked_ok` auth conjunct to delete both | 321 (+269) | −321 (~−590) |
| Hand-peeled runs: `draw_dispatch_ok` 252 + `op24_dispatch_ok_of` 183 + `op21_dispatch_ok_of` 236. Use the genesis `decide +kernel` Bool pattern (gate: kernel time with a PDA-signed CPI) | 671 | ~−550 |
| Op 9 ≡ Op 25 modulo field names (normalized diff = 0 for Audit promises + NVs, `op*_pre_facts`, books; `mk_w*_nv` differs in 3 helper names): Audit 47+47 + NV 29+29, Proofs 45+45 + 42+42 + 34+34. One kind-indexed promise (`poolWithdrawOp k` already indexes them) | 394 | ~−70 A / −110 P |
| The frame + SPL-leg block is repeated 4× (~15 each), and `BufferAndInsPromises` restates the 16 names in `AllPromises`. Use named `VaultTxFrame` / `SplLeg` defs (the owner's "named definitions") | ~68 | ~−45 A |
| P10 via the Op 24 route (`handleDepositInsurance_gen_noWrap` exists): delete `depositInsurance_eval_ok_iff` + `prefix_extract` + `refines` (124 + 251) and the Impl handler (43). P10 also gains `othersNone` + owner = tok | 418 | ~−300 P / −40 I |
| `dispatch_op*_eq` ×4 + `dexSolvent_sub_*` ×3 → one generic each (70); PB twins of Cash helpers `bufIns_{add_ok,xfer_keep_u64,custody_ok,vaultLive}`, `vaultLive_to_transferFunds`, `withFrame_empty_eq` (70 vs Cash 77) → share | 140 | ~−110 |
## 7. Suggested comments (Q9)
> **#247: aa0c6af** (statement-level). **Landed:** Ops 9 / 21 / 24 / 25 directly over the real `Core.dispatch`: exact books, authority, 5-bucket step solvency, unconditional `others` + `othersNone` frame, `mint.owner = vault.owner = tok`, classic-SPL token legs, and full-premise run witnesses including the token legs. Coverage 9 / 21. **Open:**
> - (1) Op 12 Liquidate first, as asked ("before the easier ops"); 12 ops remain.
> - (2) Pick one architecture: Ops 6 / 7 / 8 go through an Impl mirror, while 9 / 21 / 24 / 25 go direct (Audit +356 = 89 per op, Impl −4). The direct route would let P8 / P10 inherit `othersNone` + owner = tok (P10 via `handleDepositInsurance_gen_noWrap`, ~−340).
> - (3) Reject NVs witness only the unsigned arm. Zero authority, `amt = 0`, over-insurance, Op 25 wrong authority and Op 21 over-accrued have no witness at all (not even a `#guard`).
> - (4) Still open: P6 antecedent (AW:95), IM open leg, sMid, Op 7 Impl checks, delegate debit (now Op 24 too), `sync_rule`, #245 nit.
> - (5) No `Core/AUDIT.md` yet (owner direction); `#core_audit_report` could generate its table.
> - **Optimizations:** PB re-derives Cash's SPL-auth pair (−321); 671 hand-peeled run lines → the `decide +kernel` Bool pattern; Op 9 ≡ Op 25 (~−180); named frame / SPL-leg defs (−45 Audit); share the 6 PB/Cash helper twins (~−65).
> - **Ledger:** the 4 vault `ownerPin` rows and 2 buffer `counter_frame` rows come back only PARTIAL (classic SPL + `VaultLive`); a policy-generic form without `TransferFunds` would restore them.
Files: this review; `make_replacements.py` (comment section f41ccd7..aa0c6af, no row change); `audit-surface/track.tsv` +1; `audit-surface/core-track.tsv` +1.
