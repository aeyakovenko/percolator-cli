# Proof-ledger review: 76156de → 7209c37 ("Core-Ledger" 9c54f5f / 63d8fa3 / e9fed26 / 7209c37, base ebce591 = #231 refactor; 0849e22 README-only)
Static review only (`git show` / `diff` / `archive` of read-bec5e1c; lean-svm pin 66fe2cb unchanged). Nothing built. Range ebce591..7209c37: 13 files, +2,833 / −19. **New:** `Core/Audit/Ledger.lean` (284 raw), `Core/Proofs/Ledger{C13,C14,NV,NVHelpers,Step0Kernel}` (2,465 raw). **Touched:** `Audit/Core.lean` (Op 22 frame, AllPromises), `Proofs/Core.lean`, `Proofs/WithdrawNV.lean` (+1 public helper), `Check.lean` (2 imports), PROOFS / README. No `sorry` / `axiom` / `native_decide` / `maxHeartbeats`.
```
C13      genesis + ONE-STEP inductive invariant on runCore (defaultCpiHandler), NOT a trace: Audit/ has no trace or foreign-program step.
         Per-op steps PROVED (core_wave_handlers via routeOK; no hOpStep). Classic SPL only. Successful Op 23 is outside the invariant.
C14      pflTotalsExact (header = sum of active legs, flat/inactive => 0): genesis Op 5 + step (= conjunct 3 of C13's step). P6 NOT discharged.
OP 22    frame stated again: bind clause = a759fa0 verbatim; backward clause adds an absent-and-writable carve-out (weaker than a759fa0 :73)
WEAKEN   none: only SetMatcherOwnerOnly (+frame conjuncts) and AllPromises (+4) changed in Core/Audit; 0 public decls gone
LEDGER   18 / 0 / 0 / 213 / 529 before and after; re-pinned at 7209c37 with byte-identical fingerprints; restores 0 (scripted 0 hits, 5 refused)
AUDIT    Core Audit 1438 -> 1637 (+199: Ledger 193 + Core 6), Impl 1011 (=), Proofs 28645 -> 30985 (+2340). ELF: no program source changed
```
## 1. C13 `CoreBucketVaultLedger` (Q1)
- **Statement.** `dexBucketVaultSolvent`: the pid-owned DEX at `dexKey` has `C + I + R + F + B = vaultBalance` (exact Nat). Its vault is classic SPL v1 (owner `splTokenProgId`, 165 B, state 1, mint = quoteMint, owner = itself, no delegate, no close authority) with `vaultBalance ≤ splAmount`. `coreChainLedgerInv` adds `mktLedgerInv` (= `MktGlobalInv`: adl ≤ ONE, front caps, resolved ratio) on every market of the DEX and `pflTotalsExact` on every portfolio of the DEX. It is proved `↔ CustodyInv isInitSplTokenV1` (LedgerC13:73).
- **Clause 1, genesis (Op 0).** Every passing InitDex zeroes the buckets and gives `dexBucketVaultSolvent`. It gives the full invariant under 3 pre-state isolation premises (no DEX market / portfolio yet, no absent writable extras, admin not pid-owned).
- **Clause 2, step.** `coreChainLedgerInv c → LocalTxSetup → VaultLive → vaultKey ∉ sg → vaultPdaScoped → runCore` preserves it, gives `spl₀ + vb₁ ≤ spl₁ + vb₀`, and keeps SPL non-decreasing outside {7, 9, 12, 21, 25}.
  - It quantifies over every `ix`, and the proof (`core_step_preserves_ledger`) discharges each op through the pre-existing Verify `core_wave_handlers`. Nothing is assumed per op.
  - `vaultPdaScoped` includes a per-tx SHA no-collision premise on `ms[0]` (named trust).
- **"All 21 ops" is 20 plus a rolled-back Op 23.** `defaultCpiHandler` returns an error for any program other than System and SPL v1 (lean-svm Runtime:1165), so under `runCore` Op 23 always rolls back; the docstring says so.
  - Clause 3 (any `hCpi`) is a projection of the existing `TradeWithMatcherAuthSolvencyAndFrame`: bucket sum equal, `vaultBalance` frozen, and the vault unchanged when it is not passed as dex / pfls / matcherCtx / one of the first k markets.
  - It does **not** re-establish `coreChainLedgerInv`: the touched markets keep only `mktRulesFrozen`, not `mktLedgerInv`. After one successful matcher trade, clause 2 no longer applies.
  - **The carve-out is reachable:** Op 22 binds any key, so an LP can set matcherCtx = vault with matcherProg = SPL Token (owner and size checks pass), and C13 is silent there. Devnet probe: Op 23 with that binding should fail for lack of the vault PDA signature.
- **Token-2022 excluded.** InitDex accepts Token-2022 mints (`checkTokenProg`, `requireCollateralMint`; KYC `allowFreeze = 1` admits PermanentDelegate). But `runCore` cannot create such a DEX (the Op 0 promise forces `tokProg = splTokenProgId`), so Token-2022 DEXes are invisible to C13.
- **Not covered:** foreign-program steps (donations, reaping) are absent, and #227 / #229 are unchanged: `VaultLive` (nonzero lamports + native reserve) stays a per-tx premise. Verify already has the stronger results, off the Audit surface: `typedChainTrace_bounty_not_claimable` / `programAgaveTrace_preserves_globalInv` over `AgaveExternalIxStep` + any `CpiPolicyAgave` handler.
- **Witness:** a real 4-step chain from pre-genesis `nvC0` on real `dispatch`: InitDex → InitPortfolio → Deposit 100,000 → Withdraw 40,000, with the invariant at every state and buckets > 0 and decreasing. It has no market and no leg (so `mktLedgerInv` and margins are vacuous), no outflow besides Op 7, and no Op 23.
## 2. C14 `PflMarginHeaderLedger` and #245 (Q2)
- **Statement.** `totalLockedMm / totalMm / totalIm = Σ_{active j<8} lockedMm / cachedMm / cachedIm`, plus `(inactive ∨ flat) → all three = 0`.
  - Genesis: Op 5 zeroes all 8 slots, `legCount 0`, totals 0.
  - Step: literally `(core_step_preserves_ledger …).1.2.2`. It needs the full C13 invariant and inherits C13's Op 23 / foreign-step gaps.
  - Op 23: a projection of the Op 23 promise, which already stated `pflTotalsExact` pre → post before this range.
- **P6 is NOT discharged.** `Audit/Withdraw.lean` is untouched, and `WithdrawCollateralIMAtCurrentMarks` still reads `sumOpenCachedIm ≤ totalIm → …` (:178).
  - The bridge (open ⊆ active ⇒ `sumOpenCachedIm ≤ sumActiveLegField cachedIm = totalIm` on a `coreChainLedgerInv` pre-state) is stated nowhere.
  - The unconditional `core_compiled_trace_withdraw_im_at_current_marks` (Proofs/Withdraw:1046) is still off-surface.
- **NV:** the genesis half runs on its own chain. The step half is the `openChain` fixture (`concreteTypedWorld.Inv`, not reached from genesis) on Op 7, which writes no leg. The leg writers (Ops 10 / 11 / 12 / 13 / 17 / 23) are unwitnessed.
- **#245 verdict: stays closed** (Verify-level ask met at f41ccd7). The audit residual is **PARTIAL**:
  - the invariant is now on the Audit surface, and residual (2) is met (a nonzero-IM `w.Inv` fixture);
  - residual (1), "P6 assumes the antecedent", is open.
## 3. Op 22, weakening, #231, ELF (Q3, Q4, Q6)
- **SetMatcher frame (C4).**
  - Forward: `∀ k ≠ pflKey, unchanged` (= a759fa0).
  - Backward: `∀ k ≠ pfl.key, (c.accts k = none → ¬writable k) → unchanged`. That is weaker than a759fa0's unconditional :73 for absent writable keys, but it covers every existing account, so the user promise (no one else's matcherCtx is rebound) is met. Proof from Verify `setPortfolioMatcher_effect`; DslEvent still has no `nonTarget_unchanged`. Ask: drop the carve-out or explain it.
- **Weakening: none.** A script diff of public decls in Core/Audit + Core/Proofs gives 2 changed (`SetMatcherOwnerOnly` stronger, `AllPromises` +4), 0 gone, and 1 added (`openWithdraw_ledger_facts`).
- **Promise count: 46 + 46 NV.** The commit says "43/43", and Core/AUDIT.md is untouched (still 44/44, 1,438, no C13 / C14) despite e9fed26's "AUDIT.md polish".
- **#231 (8c8b9dc..ebce591) is proof-only.** It touches Verify, `scripts/DispatchStatements` (a new folded-pin check) and docs. 0 public decls gone, 11 helpers added. 9 helper statements re-bundle premises with equal content: `CoreTxCtx` = bounds + `w.Inv` + funded; `Tok22Ctx` = nd + funded + dex / acct slots + tok22 + ne22.
- **ELF.** No program source changed in 76156de..7209c37. `TypedCertifiedIndex` is untouched, so the pins are unchanged, and the README sync matches them: Core 118,344, Insurance 28,672, Reward 38,720.
## 4. Ledger (Q4)
- **No re-pin needed.** The checker gives 18 / 0 / 0 / 213 / 529 at 7209c37 with nothing stale. Re-pinned anyway: cols 1-4 `cmp`-identical to the 76156de pins, only `reviewed_at` moves.
- **Restores: 0.** A name-stripped match of all 529 WEAKER statements against the 46 public theorems in range gives 0 hits.
  - `programAgaveTrace_preserves_fullInv` refused: it needs foreign steps + policy CPI + market sums.
  - `multiDex_portfolio_le_vault_from_genesis` refused: it is per-portfolio and multi-DEX.
  - `op7_withdraw_open_multiLeg_from_genesis` refused: forward existence.
  - The two `bounty_not_claimable_maxFront5000` rows refused: PnL / NAV, not a ledger claim.
  - Each refusal is recorded in `make_replacements.py`.
## 5. Audit LOC (Q5; the stripped counter reproduces 1438 / 1011 at 76156de)
- **Audit 1637 (+199):**
  - Ledger 193 = header 5 + shared predicates 39 + C13 90 + C14 59. C13: genesis 23, step 14, Op 23 19, NV 34. C14: genesis 15, step 10, Op 23 10, NV 24.
  - Core.lean +6.
- **Impl** 1011, unchanged.
- **Proofs +2340:** C13 265, C14 136, NV 1,910 (LedgerNV 919 + Helpers 951 + Step0Kernel 40), Core +12, WithdrawNV +14.
- **Rows:** core-track 7209c37; track `7209c37 66fe2cb 5394 808 83 72 26` (insurance surface re-run, unchanged); dsl-port 22 / L13 / L14.
## 6. Optimizations (Q7; Audit numbers measured, NV numbers estimated)
- **Audit about −50 of 199:**
  - 39 promise lines restate existing promises: C13.3 (19) and C14.3 (10) are Op 23 promise projections, and C14.2 (10) is C13.2's conjunct 3.
  - C14.1 overlaps `InitPortfolioFreshAndZeroLegs` (~−8).
  - Two redundant lines: `dexBucketVaultSolvent`'s last conjunct follows from the two before it, and `0 ≤ v'.splAmount.toNat` is vacuous.
  - `mktLedgerInv` copies `MktGlobalInv`.
- **Better than trimming:** state C13 over `runCoreWithCpi` + `CpiPolicyAgave` + `Token2022NoOwnerEscalation` (`HandlerPost` already quantifies over such `hCpi`). That deletes C13.3 / C14.3 (−29) and puts Op 23 into the invariant. Optionally add the foreign-step clause (`stepFacts_of_external`).
- **NV ~1,910:**
  - `nv_depositCol_fwd` (341 raw), `initDex_nv_extras` (295) and `nv_initPortfolio_fwd` (59) hand-walk handlers that existing witnesses already run on other fixtures: `depCol_dispatch_ok` (Cash:1036), `initPortfolioFreshAndZeroLegsNV_proved`, `genesis_initDex_concrete_witness` (Bridge:792).
  - Re-basing the chain on those fixtures, or using Step0Kernel-style `decide +kernel` leaves, would save an estimated 500-700. `commitTx_{hdr,nonBal_spl}_preserved` (~130) re-derive commit frames.
  - Use Op 10 / 11 for the C14 step NV.
## 7. Suggested comments
> **#247, Core-Ledger (9c54f5f..7209c37), static.**
> **C13** is a real genesis (Op 0) + one-step inductive invariant on real `dispatch`, and every op is discharged through `core_wave_handlers` with no per-op premise. The 4-step genesis NV is good.
> Three limits:
> (1) Clause 2 runs on `runCore` = `defaultCpiHandler`, so Op 23 only ever rolls back. Clause 3 (any `hCpi`) does not re-establish `coreChainLedgerInv` (touched markets keep only `mktRulesFrozen`), so a history with one matcher trade leaves the invariant. Please state clause 2 over `runCoreWithCpi` + `CpiPolicyAgave` + `Token2022NoOwnerEscalation` (`HandlerPost` already has it). That deletes C13.3 / C14.3 (−29 lines).
> (2) It is not a trace: foreign-program steps (donations, reaping, #227 / #229) are absent. `stepFacts_of_external` / `typedChainTrace_bounty_not_claimable` exist in Verify; please lift one.
> (3) Classic SPL only: InitDex accepts Token-2022 (incl. KYC PermanentDelegate) mints, but no C13 statement covers such a DEX. Please say so in AUDIT.md.
> The matcherCtx = vault carve-out is reachable (Op 22 binds any key; SPL Token passes the owner and size checks); please state the Agave ownership fact that covers it.
> **C14:** fine as an invariant, but `WithdrawCollateralIMAtCurrentMarks` still assumes `sumOpenCachedIm ≤ totalIm` (:178). Please add the bridge (open ⊆ active ⇒ ≤ `totalIm` on a `coreChainLedgerInv` pre-state) and restate P6 without the antecedent. The C14 step NV is Op 7, which writes no leg; please use Op 10 / 11. C14.2 is C13.2's conjunct 3 (−10).
> **Op 22:** the frame is back (forward = a759fa0). The backward clause adds `c.accts k = none → ¬writable`; please drop it or explain why.
> **No promise weakened;** ledger 0 stale (fingerprints identical). #231 is proof-only. **Docs:** the commit says 43/43, the real count is 46 + 46, and Core/AUDIT.md was not updated (still 44/44 and 1,438, no C13 / C14).
> **Size:** Audit +199, of which ~39 lines restate existing promises; the NV is 1,910 lines, and re-basing it on the existing deposit / genesis fixtures should save ~500-700.

> **#245 (closed), audit-level follow-up at 7209c37.** C14 `PflMarginHeaderLedger` puts the margin ledger on the Core Audit surface: genesis (Op 5) + preservation by every op, flat ⇒ 0. The nonzero-IM witness residual is met by the `openChain` fixture. The P6 residual is still open: `Audit/Withdraw.lean:178` keeps the `sumOpenCachedIm ≤ totalIm` antecedent, and no Audit statement connects C14 to it. The step also excludes successful Op 23 trades (default CPI handler). Verdict: PARTIAL; no reopen needed if #247 tracks the bridge.

Files: this review; `make_replacements.py` (76156de..7209c37 section) + `replacements.tsv` (re-pinned at 7209c37); `audit-surface/{core-track,track,dsl-port}.tsv`.
