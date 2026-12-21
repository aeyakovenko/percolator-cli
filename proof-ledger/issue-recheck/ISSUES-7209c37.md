# Recheck of 8 own percolator-lean issues at 7209c37 (2026-12-21)

**Heads.** percolator-lean origin/main `7209c37e` (lean-svm pin `66fe2cb`). lean-svm origin/main `882e2da`. That is 32
commits past the pin, including #128 items 17–24. Those items are **ungraded** here: present on lean-svm main, not
pinned, not reviewed by us.

**Method.** Static read only, via `git show` / `git grep` / `git log -S` in `build-tree/read-bec5e1c` and
`build-tree/read-lean-svm`. Nothing was built.
- C13 / C14 (`9c54f5f..7209c37`) have not been built or reviewed by us.
- #261 (the 76156de build failure) is still open.
- Ledger state is our last re-pin: `replacements.tsv` at 76156de, 529 WEAKER.

**Inputs.** The issue threads; #247; lean-svm #124 / #127 / #128; `DSL-FIXABLE-GAPS.md`; `REVIEW-{2b8dbc6,63923a3,76156de,de9dd95}`.
- None of these REVIEW files mention the 8 issues.
- No ebce591-range note exists in this tree, so we read `8c8b9dce` / `0a6a8e1d` / `ebce591e` directly.

| # | verdict | one line |
|---|---|---|
| 203 | CLOSE-superseded | Asks 1–3 are met in Verify (typed views, paying partial+full vault exit with an open-portfolio witness, partial+full #199, per-op walls deleted). The size concern (vault pay stack alone is 9.9K lines) moves to #247; the Audit-level ∀ vault exit is #253 |
| 206 | CLOSE-superseded | The OpContract/G1–G6/40K plan is replaced by #247 (handler = model, Audit/ promises) and lean-svm #128 (generic machinery). Row acceptance stays in #200. Vault Op 7 forward is untracked (proposed for #253); the G5/G10 point lives on as #220(a) |
| 240 | CLOSE-superseded | The #247 metric (Audit/Impl ≤ 1×, (Impl+Audit)/Impl ≤ 2×, proofs unaudited) is this issue's target. Missing README ratios (Vault / Insurance / Reward) go to #247, the lean-svm budget to #124 / #127 |
| 232 | CLOSE-superseded | Ask 1 is done in lean-svm for non-CPI shapes (VerifiedHandler, `Outcome`); the CPI half waits on #128 #22 / #24 (lean-svm main, unpinned). Asks 2 / 4 → #247 + #128 #6. Ask 3 → lean-svm #127 + #249 |
| 220 | COMMENT | `coreRebalance` is gone and the per-opcode bucket spec is real. Still open: `CoreRely`, the `vNav`/`iReserved` pins, free `realizePnl` amounts, and the named ledger rows WEAKER |
| 227 | CLOSE-fixed | Item 2 is fixed (pre-state `CoreLedger` / `VaultCoreLedger`). Item 1 is derived on `LedgerTrace` only. Item 3 was answered by lean-svm ce3aca1 and later purged, so the rest is lean-svm #127 R3. The native residual moves to #229 |
| 229 | COMMENT | The docstring is fixed. The Core-side reserve is discharged for direct + classic-SPL ops. C13 restates it as a per-step pre-state `VaultLive`, still not carried across a trace. The external-SPL `token` premise is unchanged |
| 235 | COMMENT | The source guards are in, and the bounded `Query` path has a negative witness. The lean-svm model still reads 0 past `data_len` (now a named TCB divergence). Every raw-SolanaM handler and the `after` / pre-compute stages escape `Bounded` |

---

## #203: CLOSE-superseded (asks 1–3 met; size → #247, Audit exit → #253)

### Comment
```markdown
Closing at 7209c37 (static read, not built). The three asks are met in Verify:
- (1) Shared kit `PromiseDelayedExitFwdKit` with typed views (7872a27e, 0a6a8e1d). Paying vault exit from pre-state
  `VaultCoreLedger` (PromiseVaultPayFwd:1302): partial `withdrawVault_cpi_settled` (:5499), full burn
  `withdrawVault_full_cpi_settled` (:8200), open-leg witness (:9591, pay 105,000). Ops 7/8 off the old kit (a148dd5).
- (2) `core_dispatch_bilateral_reduce_close_exists` covers partial and full closes (PromiseCoreTradeFwd:403, :480).
- (3) The per-op walls are gone (`PromiseCoreFullFrame` deleted in 7963149a). Frames come from `opKept ix o`.
  Per-kernel `_foot` lemmas remain (`PromiseCoreKernelFootprints`, 549 lines).
Superseded on size: Verify is 66.5K, and the vault pay stack alone is 9.9K lines. Audit LOC is the metric now (#247).
The ∀ `WithdrawVaultSettles` promise in `Vault/Audit` is tracked in #253.
```

### Evidence
- Raw `+72/88/96/296` hits: `PromiseDelayedExitFwdKit` 0, `PromiseVaultDelayedExitFwd` 1. `PromiseVaultPayFwd` has 78, but the samples (:321, :341, :1750, :6134) are the ABI slot → data offset (`slotPtr + 88`), not field offsets. Fields go through `PvRecOff` / `PflOff`.
- Remaining footprint files at head: `PromiseCoreKernelFootprints` (549 lines, per-kernel `_foot` lemmas such as `settleAndRefreshLeg_foot`), `PromiseCoreMatcherFootprints` (180) and `PromiseCompanionFootprints` (690).
- `git log -S core_dispatch_wall` ends at `7963149a`. That commit message reads "delete PromiseCoreFullFrame.lean … derive all 21/21 Core market-field frames directly from WaveHandlers".
- `StepBoth` / `HandlerBoth` live at `PromiseCoreWaveHandlers.lean:120-130`.
- 0a6a8e1d (#231 H2) unifies `request_matures_of_step` / `admitted_of_core_invoke` across insurance and vault.
- Verify LOC at head: 66,503 (`git grep -c ''`).

---

## #206: CLOSE-superseded

### Comment
```markdown
Closing as superseded by #247 (Impl/ Audit/ Proofs/ on the VerifiedHandler DSL). The pieces map as follows:
- **Per-opcode `OpContract`** → a declared handler with `Outcome` (ok ↔ Enabled ∧ exact commit), via lean-svm
  `verify_prefix`. Core: 9 ops compiled, 3 (10/11/12) header-only (README counts 12/21).
- **`LinkedCpi` / `svm_fwd_step`** → lean-svm #128 #3 (CPI as a declared effect) and #22 (forward TransferChecked,
  on lean-svm main, not yet pinned).
- **G1** → Core `AllPromises`. **G4 / G5** → per-program share-sum / ledger promises (#128 #6). **G6** → lean-svm #127.
- **The 40K cap** is gone (12-20): audit LOC is the metric.
On dcccrypto's two corrections:
- Op 23 forward is gap C10 (still backward). Vault Op 7 (AMM exit) forward is not tracked anywhere: proposed for #253.
- The refreshLeg-takes-insurance hole is still open as #220(a) (free `realizePnl` amounts) and gap C11 (Op 10 drops
  `InsRel`). The legacy `CoreWorld` still has one `insurancePool` (PromiseCoreWorld:71).
Row-level acceptance stays in #200 (529 WEAKER at 76156de).
```

### Evidence
- `Percolator/Core/Audit/Core.lean:120-155` has `AllPromises` with 44 promises + NVs. README:44 says "12 / 21 live ops" on #128; dsl-port.tsv at 2b8dbc6 marks 10 / 11 / 12 as header-only (hand-written kernels).
- The full #253 body and comments never mention Op 7 / AMM / takeover.
- lean-svm `HandlerContract:247` `Outcome`. This is the grading key in `DSL-FIXABLE-GAPS.md`.
- `PromiseCoreWorld.lean:71` still has `insurancePool`. That model is legacy Verify, not reached by `Core/Audit`.
- #218 (stuttering refinement, #206 row A) is closed.

---

## #240: CLOSE-superseded

### Comment
```markdown
Closing as superseded by #247, which adopted this target with a sharper metric. Per program, Audit/ ÷ Impl/ ≤ 1× and
(Impl + Audit) ÷ Impl ≤ 2×. Proofs are kernel-checked and not audited, and Verify LOC is secondary since 12-20.
"Handler = model" is the #128 DSL: Core 9 ops compiled + 3 header-only, Gov 5/10, Insurance 2–5 on `Query`.
Done-check status, README:44-51:
- Ratios are reported for Core (0.51×), Governance (0.99×), Oracles (0.63×), Matchers (0.27×) and Incentives.
- Vault, Insurance and Reward have no ratio. Core's 1,438L predates C13/C14 (+284 lines in `Core/Audit/Ledger.lean`).
- These belong in the #247 per-commit surface report.
The lean-svm size budget belongs to lean-svm #124 (audit-surface trim) and #127 (zero-audit-LOC chain).
```

### Evidence
- README.md:42-51 holds the per-program table.
- `git diff --stat 0849e229 7209c37` shows `Core/Audit/Ledger.lean +284` after the README sync.
- The #247 body §1 states the metric.

---

## #232: CLOSE-superseded

### Comment
```markdown
Closing as superseded. The end state proposed here ("make the program the functional model") is the #247 design.
- **Ask 1 (generic `Validates`): done in lean-svm for non-CPI shapes.** VerifiedHandler (be6aa01+) gives
  `verify_prefix` / `Outcome` once. Core has 9 ops compiled + 3 header-only, Gov 5/10 too. CPI handlers still take
  `after_ok` by hand; #128 #22 / #24 (on lean-svm main 882e2da, unpinned, ungraded) target that.
- **Ask 2 (retire legacy):** this is the #247 Verify → Proofs/ move. Verify is still 66.5K and grows (+782 at 9164c2e).
- **Ask 3 (ELF lift):** → lean-svm #127 (closed `ChainRefines` per program) and #249 (0/12 ELF certs).
- **Ask 4 (trace / `Inv`):** → #128 #6 (trace / ledger VCs).
  - Core C13 / C14 (`Core/Audit/Ledger.lean`) and Gov Genesis solvency are the first Audit ledgers.
  - Insurance share-sum is open (#247, 41b111c review item 3).
  - Companion CPI flows → #220.
```

### Evidence
- lean-svm `VerifiedHandler.lean`, `VerifiedCpiHandler.lean`, and `HandlerContract.lean:247` (`Outcome`).
- `Core/Audit/Ledger.lean:112` (C13) and `:219` (C14).
- dsl-port.tsv rows 6–25, I2–I5, G5 / G10.

---

## #220: COMMENT (still open)

### Comment
```markdown
Status at 7209c37 (static). The header's "no catch-all" is true only for the bucket spec.
- **Fixed:** `coreRebalance` is gone. Each opcode gets `CoreBodySpec` (bucket relation + explicit `opAuth`) via
  `coreOpContract` (Promise6ProgCompiledRefinement:62-128).
- **Open:** (a) `realizePnl` / `liqFee` amounts are free of any position or mark relation (AbstractKernelSpecsCtx:332,
  :350). (b) `CoreRely` is assumed for the 5 CPI companions (`progAdm` :519-525; Promise6ProgRg:162). (c) `reservedZero`
  / `vNavZero` pins (:268-269). The named ledger rows are still WEAKER at 76156de.
- **lean-svm should provide:** caller handler × named callee contract → one composed step that keeps the callee's
  ledger (#128 #3, with `CalleePostSpec`), plus a two-program `ChainTrace` (#6 / #17). This replaces `CoreRely`.
- **percolator-lean should do:** exact books on Ops 10 / 11 / 23 (gaps C9–C11; "weak" in dsl-port), then a
  cross-program `Percolator/Audit/` promise: a companion deposit / withdraw keeps Core C13 and the depositor's claim.
- Once the Core ops are DSL-compiled with exact `Outcome`s, (a) dissolves and the abstract `CoreStep` model is not
  needed. (b) needs explicit work. Suggest merging #176 into this issue.
```

### Evidence
- p6cr header `:15`: "Boundary (#220 Stage 2): CPI companions assume `CoreRely`, `s.vNav = 0`, `s.iReserved = 0`."
- `DexMatch.reservedZero` / `vNavZero` are at `:268-269`.
- `CoreAdm` (`:36-40`) still carries `w.TxVaultScope`, which is per-step `StepScope.funds` (TypedChainComposition:327-335).
- Rows still WEAKER in `replacements.tsv` at 76156de:
  - `TypedBufferNavAndBounty.combinedBufTrace_refines_bufferTrace`
  - `TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws`
  - `TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace`
  - `TypedCorePoolNavComplete.compiled_core_and_pool_trace_nav`
- #258 (old handler names in this file) is closed. c2bc8cd4 routes through `TypedTradeDslBridge` / `TypedRefreshDslBridge` (`:93-99`).

---

## #227: CLOSE-fixed (residual moved to #229 / lean-svm #127)

### Comment
```markdown
Closing at 7209c37 (static).
- **Item 2: fixed.** The two settlement theorems take no `FundedSite` / `CoreReady` / `Admitted` / `CalleeFunds`.
  - `withdraw_cpi_settled` (PromiseInsBufWithdrawCpi:1483) takes pre-state `CoreLedger` + `LedgerFunds` + `Registered`
    (0f6e98d, e0db2acc).
  - `withdrawVault_cpi_settled` (PromiseVaultPayFwd:5499) takes `VaultCoreLedger` (:1302) (4e853731, 9d8b3849).
  - `admitted_of_core_invoke` derives the old `Admitted` (0a6a8e1d).
- **Item 1: derived on `LedgerTrace` only.** lean-svm 5219241 adds `reapLedger` and `native_of_ne`.
  `LedgerTrace.typed` / `.handler` (PromiseCoreCompiledBridge:146, :169) build `StepScope.funds` from `LedgerFunds c0`.
  Left over: the `accounting` / `token` premises → #229. G2 `CoreAdm` still takes `TxVaultScope` → #220.
- **Item 3: answered, then removed.** lean-svm ce3aca1 proved `host_iff` (new ↔ `CompatibleClears` under the old field).
  #124's purge (7ca3081) deleted it together with the legacy layer. The cert `hostSafe` question is lean-svm #127 R3.
```

### Evidence
- `git grep FundedSite|CoreReady` at head returns empty. `CalleeFunds` binders remain in the generic helpers (PromiseLinkedCoreCpi:219-452), which the settlement theorems discharge internally. `Admitted` survives as a derived fact (`admitted_of_core_invoke`).
- Binders at PVPF:5499-5512 and PIBWC:1483-1492.
- `VaultCoreLedger` fields are all `c.acctOrEmpty` / `wm` facts (:1302-1330).
- lean-svm `AccountFunding.lean:99-135` (`native_of_ne`, `reap`). `5219241` is an ancestor of `66fe2cb`.
- `git log -S HostCompatibility` in lean-svm gives ce3aca1 (added, "Supports percolator-lean#227") and 7ca3081 (purged).

---

## #229: COMMENT (still open)

### Comment
```markdown
Status at 7209c37 (static).
- **Fixed:** the docstring (65e5493e; PromiseCoreCompiledBridge:187-188). `LedgerTrace.handler` (:169) discharges
  `accounting` for the direct ops (7497164e) and the classic-SPL vault ops (65e5493e).
- **Open:** (a) `.core` (:142) still takes it for InitDex, Op 12 (fee transfer), Op 23 and Token-2022 vault ops.
  (b) `.external` still takes `token` (:133). (c) C13 (Core/Audit/Ledger.lean:112) has no post-state premise, but it is
  Genesis + one step and re-assumes the reserve each step as pre-state `VaultLive` (Core/Audit/Withdraw.lean:30-33).
- **lean-svm should provide:** a `ChainTrace` that carries `LedgerFunds`, with SPL steps from a modeled SPL program
  that discharges `token`; its per-op VC may assume `LedgerFunds c` (#128 #6, proposed extension of
  `chainTrace_preserves_solvency`).
- **percolator-lean should do:** prove `LedgerFunds` preserved for the 4 remaining op classes, then restate C13 as a
  trace theorem from Genesis + `LedgerFunds c0` (classic SPL only, stated). Dissolves for DSL ops:
  `CpiUpdate2.ledger_local` / `ledger_cpi` (lean-svm QueryCpiUpdate:311-322) give it, given `SplNativeSafe`.
```

### Evidence
- `LedgerTrace` constructors are at PromiseCoreCompiledBridge:127-142.
- `LedgerTrace.handler`'s `op : DirectOp o ∨ TokenOp o ∧ slotKey ms 6 = splTokenProgId`. `DirectOp` excludes `initDex` / `liquidate` / `tradeWithMatcher` (PromiseCoreWaveHandlers:116-117).
- C13 part 2 premises: `coreChainLedgerInv`, `LocalTxSetup`, `VaultLive`, `pid ≠ splToken2022ProgId`, `vaultKey ∉ sg`, `vaultPdaScoped`. There is no `LedgerFunds` conclusion.
- C13 is not wired to lean-svm `DslLedger.chainTrace_preserves_solvency` (`git grep chainTrace` in `Percolator/Core` returns only the Op 12 `dexLiabilityLedger`).
- lean-svm `HandlerLedger.lean:20-60` holds `Outcome.native` / `Outcome.ledger`.

---

## #235: COMMENT (still open)

### Comment
```markdown
Status at 7209c37 / lean-svm 882e2da (static).
- **Fixed (program side, per thread; Vault guards re-seen at PercolatorVault:759/788/1135):** Core 19, Vault 3/4/9,
  Reward SubmitBid (38314b3), and Insurance (dae6a4c / accb07b).
  The bounded `Query` path rejects the unguarded shape (`unguardedWithdraw_not_bounded`, InsuranceContract:591), and the
  paying Withdraw runs on it. Per Solizardking's replay, deployed r16 (`6602dad3…`) still runs the unguarded shape.
- **Open (model):** `rawLoadU64` (lean-svm Runtime:1885) and `slotByte` (World:334) are total past `data_len`. lean-svm
  AUDIT.md:155 now names this a TCB divergence. Outside `Bounded`: every raw-SolanaM handler (Core 0/2/4/5/13/16/17/19/23,
  the kernel tails of 10/11/12, Insurance 0/1, most companions), `CpiUpdate2.after`, and the pre-compute stage (#128 #15).
- **lean-svm should provide:** either loads that fault past `data_len` (proposed: a SIMD-0460 region model, not a DSL item),
  or confirmation that #127's source memory-safety premise uses per-account `data_len`, not the padded buffer.
- **percolator-lean should do:** port the remaining ops to the DSL, where `check_bounded` makes this dissolve, or add a
  per-op `Bounded`.
```

### Evidence
- lean-svm Runtime.lean:1885-1886: `rawLoadU64 ptr s := .ok (s.readU64 ptr) s`. World.lean:334 `slotByte` is unchanged.
- Since #235 was filed, lean-svm's `#235` commits (46d2001, 3070309, 955345a, c8a797d) touch only `Query` / `AccountRegion` lemmas. `AccountRegion.initial_load_oob` is still not connected to execution.
- lean-svm AUDIT.md:155-160 states the divergence and the `CpiUpdate2.Bounded` `u.after` exclusion.
- `withdraw_bounded` is used at Insurance/Proofs/InsuranceWithdraw:460, :566.
- dsl-port.tsv at 2b8dbc6 gives the compiled_from_DSL column per op.
