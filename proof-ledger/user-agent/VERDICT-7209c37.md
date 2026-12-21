# User-agent verdict: Percolator mainnet round 16 (2026-12-21)

**Evidence rev = 7209c37**, the newest rev with both `proofs-` and `elf-` logs in `build-tree/bc2a0c6`.
- `proofs-7209c37.log` ends **PROOF-EXIT=1** with two failures:
  - `:7000-7002` `TypedCompanionFixes` (omega).
  - `:7079-7091` `PromiseCoreLiqAndAdl`: `healthy_position_immune_to_liquidation` and `compiled_liquidate_passes_guard` are **sorryAx**.
- `Core.Check` itself passed (`:7199-7200`, 33 Audit and 3777 Proofs theorems, axioms = propext/choice/Quot.sound).
- Last fully green rev with both logs: **9164c2e** (`:1004` PROOF-EXIT=0), 59 commits behind.

**Source reviewed = origin/main 47ccb3a.** origin/main moved while I was reviewing, to 0ac3b0a1 and then a989425e:
- 0ac3b0a1 (#261) *claims* to fix both failing modules.
- a989425e ports Op 23 to the DSL and adds a taker quote bound and IM to its promise.
- 0ac3b0a1 has no proofs log. The a989425e log was still running at 12:35Z (no PROOF-EXIT line yet, 0 sorryAx so far), so both are **unevidenced**.

**Deployed = 85709e4.** All checks below were reproduced by me:
- I dumped all 6 programs from mainnet over public RPC (read-only). The full 64-hex sha256 of each matches `frozen-85709e4/*.so` and `elf-85709e4-strict.log`; Core is `a79323f1…`, 113664 B.
- `solana program show` reports `Authority: none` for all 6 programs.
- `proofs-85709e4.log` PROOF-EXIT=0, 0 sorryAx.
- 85709e4 predates every per-program `Audit/` promise. Main pins different ELFs (`TypedCertifiedCore.lean:20-21` = 118344 B `a505c801…`), so **no current Audit theorem is about the deployed bytes.**

## 1. VERDICT: **DO NOT DEPOSIT**

The standing instruction requires a machine-checked proof that, apart from oracle, keeper and counterparty risk, the code cannot lose or freeze funds. That proof does not exist, for five reasons.

1. **No theorem reaches the bytes.** Every certified leaf takes `CheckedArtifact` / `FullCursorReplayCertificate` / `CheckedCursorRuntimeObligations` / `SourceCorrespondenceOn` as *parameters*. No closed instance exists for any Percolator ELF, only toy ones. `--certify` runs natively and is not kernel-checked. The repo admits this as G6 (`PROOFS.md:1917`).
2. **The current Audit layer (main) is safety-only, and only for single transactions.** It has:
   - no per-user claim ledger (Σ portfolio capital/claims vs `Dex.totalCapital`);
   - no general exit liveness (G3, `PROOFS.md:1914`);
   - no Audit-level no-over-liquidation statement, and the Verify one did not build at 7209c37;
   - insurance exit liveness that is vacuous against the real Core.
3. **The deployed bytes are covered only by the older 85709e4 proof set,** which has the same structural gaps.
4. **The source is not stable.** The newest evidenced rev fails its build, and main moved twice during this review.
5. **A trusted residue remains that is not one of the three named risks:** the sBPF machine, syscall and CPI model (`ProgramMachine`, `defaultCpiHandler`), the Agave input contract, and the SPL Token model. None is proved against Agave.

## 2. Principal actions (main 47ccb3a source; bytes column = deployed)

Ratings: P = PROVEN, PA = PARTIAL, N = NOT PROVEN.

| Action | Safety | Liveness | Bytes | Trust beyond named risks |
|---|---|---|---|---|
| Deposit collateral (Op 6) | **P** (src): exact books, signer = token authority, 4-account frame. `Cash.lean:14-24` via `Withdraw.lean:75-100` | N: no forward theorem | N (G6) | SPL v1 model, `LocalTxSetup`, `VaultLive` |
| Open / increase trade vs AMM (Op 23) | **PA**: taker signs, dex books conserved, LP matcher pinned (`TradeAndLiq.lean:234-272`). At 47ccb3a there is **no IM, limit price or LP spread bound**. a989425e `:221-262` adds a taker quote bound and IM (unbuilt); the LP-side mark clamp is still absent | N (G3) | N | arbitrary `hCpi`; matcher quote only `0<p≤MAX_PRICE` (`Matchers/Audit/OracleAmmMatcher.lean:99`) |
| Reduce / close trade | PA: same promise | PA: Op 11 mode-1 bilateral reduce only (`PromiseCoreTradeFwd.lean:275`); no Op 23 close forward | N | as above |
| Withdraw, flat (0 legs) | **P** (src): owner-only, `amt≤capital`, IM (`Withdraw.lean:154-186`) | PA: `op7_flat_withdraw_exists` (`PromiseCoreFlatWithdrawFwd.lean:603`) assumes `booked: amt≤totalCapital`, `backed: amt≤vaultBalance` (`:50-51`). These are unproved because no per-user ledger exists | N | per-user ledger gap |
| Withdraw with open legs | P (src): IM at current marks (`Withdraw.lean:166-179`) | **N** (G3: "flat-cash exit with an open leg … lack[s]") | N | — |
| Liquidated only if unhealthy | **PA** (per leg, source only); nothing at Audit level. `LiquidateMode0/1` (`LiquidateDsl.lean:54-134`) never state a victim health precondition, and Mode 0 runs with no signer (NV `:153-165`). The Verify theorem (`PromiseCoreLiqAndAdl.lean:78-92`) is sorryAx at 7209c37. A per-leg guard on success survives in `liquidate_summary` (`PromiseCoreCompiledBridge.lean:269-295`, built) | n/a | N | health is **per leg**: a cross portfolio's gain on the other leg counts only once realized; full-leg close plus a fee on full notional is allowed |
| Claim after resolution (Ops 16/17) | **P** (src): fixed pro-rata `resolvedNum/Den`, order-independent, books (`WindDown.lean:126-146, 187-218`) | PA: ResolveMarket fwd only for `totalPosPnl≠0`, ClaimResolved only for `posPnl<totalPosPnl`, ClearDeadLeg only at zero OI. Composed wind-down unproved (G3) | N | — |
| Insurance LP deposit | PA: exact floor mint and dead shares (`Insurance/Audit/InsuranceCpi.lean:193-237`), but it holds for *any* CPI, so payment is not stated | N | N | — |
| Insurance LP exit | PA: owner-only receipt frame `:479-488`; ledger only Σ≤total `:437`; payout `floor(burn·I/S)` (I only: exiters forfeit fronted F) | **N/vacuous**: `WithdrawLive`/`DelayedExitLive` `:318-383` assume `CoreAccepts` `:67-78` (the Core CPI returns 0 for *every* input), whose only witness is a no-op stub. The real-Core `withdraw_cpi_settled` (`PromiseInsBufWithdrawCpi.lean:1483`) assumes `CoreLedger` solvency and no interleaving | N; `withdraw_checked_settled` `:1761` needs `art`/`obs` | `CpiNoForgePid`, `CoreLedger`. **Post-7209c37 files unbuilt** |
| Vault LP deposit | **N**: `DepositVaultSafetyAndAuth` (`Vault/Audit/VaultCpi.lean:371-393`) covers auth only; no mint/NAV/payment statement | N | N | — |
| Vault LP exit | PA: gates only (`VaultCpi.lean:202-230`), no payout or books | PA (unbuilt): `WithdrawVaultSettles` (`Vault/CrossAudit.lean:371-398`) needs `AuditCoreSplFacts` `:283-309`: `pay≤free capital` and an IM exit gate. **Traders can strand the last LPs**, and no escape theorem exists | N | `LedgerFunds`, G4 reducing-fill |
| Close account / reclaim rent (Op 19) | **P** (src): portfolio owner-only, all-zero, exact lamports (`AdminAndOracle.lean:169-187`) | PA: `op19_closeAccount_constructive` (`PromiseCoreWindDownFwd.lean:53`) for an already-flat, emptied account | N | — |

Global safety:
- `CoreBucketVaultLedger` (`Core/Audit/Ledger.lean:112-148`) proves 5-bucket sum = `vaultBalance` ≤ SPL vault across all ops. That is **aggregate only**; `liabilities` = bucket totals (`TypedChainComposition.lean:358`).
- `CustodyInv` (`:210-219`) has no Σ-portfolio term.

## 3. Blocker list (smallest-surface form)

Ordered by importance. Each entry gives the audit-LOC delta (statements plus reached definitions; proofs not counted).

1. **[toolchain] One end-to-end ELF chain theorem.** `ChainRefines elfBytes P.dispatch` from a kernel-checked closed `FullCursorReplayCertificate` per deployed ELF (`decide +kernel`, no `native_decide`), plus:
   - generic `SourceCorrespondenceOn` for the `Lower` extraction (or via the DSL `SourceSim`);
   - `CursorSourceObligations` derived from `checkCursorReplayBundle`;
   - `hostSafe` / `syscallPreservesRodata` from decidable checks;
   - Core passing `--check-spill` (it fails today).

   Delta: +100 generic, +5 per program; deletes about 12 `TypedCertified*` leaves (−600). The statement surface shrinks toward lean-svm MIN-A (≈1.5–2.4K vs 18K).
2. **[protocol] Per-user claim ledger.** `Inv c → Σ_{pfl∈dex} (capital + lockedMm + claimable posPnl) + Σ receipts ≤ totalCapital + totalResidual (+ I + B + Rew) ≤ vaultBalance ≤ SPL(vault)`, preserved by all ops, as one generic DSL `KeyedLedger` instance. It discharges the `booked`/`backed`/`CoreLedger`/`LedgerFunds` premises everywhere. +40.
3. **[toolchain + protocol] Generic exit liveness.** One lean-svm composition lemma ("a DSL handler with `ok ↔ checks` commits its declared effect"), instantiated once per program as `ExitLive`. Shape: `Inv c ∧ owner signs ∧ legs fresh (keeper) ∧ oracle fresh (Pyth) →` a committed tx sequence (refresh → reduce vs AMM within limit → Op 7) that pays exactly `capital` (or `resolvedPayout` after wind-down), **under arbitrary interleaving** of others' txs. Covers withdraw-with-legs, Op 23 close, wind-down (14→13*→16→17→7), insurance (request→any trace→withdraw) and vault (request→any trace→3/9). +120, deleting the per-op `*Fwd` fixtures and `CoreAccepts` liveness (−300).
4. **[protocol] No over-liquidation on the live dispatch, in Audit.** `coreOk liq → ¬PortfolioHealthy pre (at the oracle mark after settle)`, at **portfolio** level, or explicitly named per-leg semantics. Add `closeQty ≤ minimal restoring qty ∨ (full close named by design)` and `fee ≤ liqFeeBps·closed notional`. +25 (fixes the sorry'd file).
5. **[protocol] Op 23 two-sided price bound.** `|execPrice − markPrice| ≤ markPrice·(imBps−mmBps)/BPS` for the **LP** side, plus taker `limitPrice`, fill ≤ maxQty, post-trade IM on both. Matcher `execP` within oracle ± configured spread (`OracleAmmQuote`). +25.
6. **[protocol] Insurance.** Replace `CoreAccepts` with a named Core callee contract discharged by #2; add `InsDepositPaid` (Core Op 8 transfer happened) and `DelayedExitAnyTrace`; state `ShareLedger` as equality (with dead shares). +90 / −150.
7. **[protocol] Vault.** `VaultDepositBooks` (mint = floor, dead shares, Core packet) + `VaultShareLedger` + cross-op `OwnerOnlyReceiptFrame` (Op 9 exception: burns pending only, pays owner only) + payout formula on Op 3/9 + Op 1/Op 4/unknown-op promises + exit-gate escape. +240 / −150.
8. **[protocol] ADL/haircut tied to compiled code.** The haircut is applied only after the buffer and insurance are exhausted and is ≤ uncovered bad debt. The current `liquidation_waterfall_conserves_value` (`PromiseCoreLiqAndAdl.lean:116`) is generic arithmetic only. +25.
9. **[ops/toolchain] A green strict build (PROOF-EXIT=0) of the exact rev deployed, then redeploy on new ids.** The current deployed bytes can never acquire the main Audit layer. +0 LOC.
10. **[toolchain] Runtime model as named, bounded trust.** Either prove `ProgramMachine` / syscall / CPI / SPL model ⊑ Agave rbpf, or the principal must accept it explicitly as a fourth trusted item. A differential test is not a proof. Cost: ISA ≈2.0K + used syscall/CPI specs ≈1.5K audit lines.

**Audit-surface estimate at which I would say DEPOSIT.** Today: about 5.3K per-program Audit + about 10.7K program + lean-svm 4.1–5.3K, roughly 20–21K.

| Component | Target |
|---|---|
| Core Audit | ≈1.0K (from 1.64K: generic DSL `ok↔checks` + one ledger Inv + one ExitLive replace the 44 per-op promise/NV pairs) |
| Insurance | ≈0.35K |
| Vault | ≈0.45K |
| Matchers | ≈0.2K |
| Oracles | ≈0.25K |
| Reward | ≈0.25K (Governance/Incentives are not deployed: 0) |
| Per-program Audit total | ≈2.5K |
| Program source (DSL-as-source) | ≈10K |
| lean-svm one-time | ≈1.5K MIN-A + ≈2.0K ISA + ≈1.5K syscall/CPI |
| **Total** | **≈17.5K** |

**Deletable today:**
- the 44 per-op `*NV` that only show "some call succeeded" (≈600);
- `Reject*` promises implied by `ok↔checks` (≈300);
- the stub-based `WithdrawLive`/`DelayedExitLive`/`CoreAccepts` (≈150);
- Vault Op 7/8 isolation promises (≈150);
- the abstract `PromiseVaultLp` / `PromiseInsuranceLp` / `CoreWorld` models (they do not refine compiled code: G2, G4, G10);
- the per-op `*Fwd` fixtures once #3 lands.

## 4. Actual code risks (not just missing proofs)

- **Strand by counterparties (vault LP).** The Op 3/9 exit gate `totalIm ≤ (capital−pay+lockedMm)/5` (deployed `PercolatorVault.lean:1345` @85709e4; `CrossAudit.lean:300-303` main) lets open AMM positions block the last LPs indefinitely.
- **Forced zero-pay burn (vault).** If equity was 0 at request, exitCap = 0, and anyone may Op 9 after unlock and burn the pending shares for nothing (`PercolatorVault.lean:2206-2207` main). Deployed uses the same path: Op 9 at `:1782` and `pvExitCapLimit` at `:894-925` @85709e4. I did not trace it line by line. The owner must cancel before unlock.
- **Insurance minPayout guard dropped.** It is read only when ix length is exactly 17 (deployed `InsuranceModule.lean:682` @85709e4; main `:787`); deposit uses ≥17. A client footgun.
- **Insurance exit pays I only.** Fronting with `maxFrontBps=10000` can take I to 0, so exits pay 0 and resolve writes F off. Deployed 85709e4 additionally prices deposits at I+F but pays I (#252, fixed 8bcaf2fe): late depositors lose to existing LPs.
- **Deployed bugs fixed later.** Both have negligible value:
  - #234/#235: Insurance Ops 2/4 read market fields before the size check, which faults on a closed market and strands receipt rent.
  - #236/#237: mode-1 full close reverts if the counterparty leftover would be unclosable (liveness grief).
- **Op 19 market branch has no authority check.** Anyone can close a drained resolved market and keep its rent (~0.004 SOL).
- **Per-leg liquidation health on cross portfolios** (suspected, not traced). Unrealized gains on the other leg do not count until realized via the pool or fronting. An attacker who inflates a market's unrealized gains via self-trade, and refreshes selectively, might make one prize leg liquidatable while the portfolio is net healthy. Losses also consume shared free capital first (`settleFirewallLoss`).
- **Bankruptcy drift (economic).** Mode-1 takeover needs liquidator/vault capacity. Large unhealthy positions drift into mode-0 bankruptcy, which hits buffer, then ADL on winners, then fronted insurance.

## 5. BOUNTY (attacker side, deployed 85709e4 bytes)

Every row's "bytes" column is **N** (G6). "Main source only" means the cited Audit file does not exist at 85709e4. No cell is rated P, because nothing is proven for the deployed bytes.

| Attacker action | Take | Strand |
|---|---|---|
| Trade / matcher trade vs prize or AMM (Op 11/23) | PA: dex books + owner sign (`TradeAndLiq.lean:183-272`); LP-side price bound unproved (matcher `execP≤MAX_PRICE` only) | N (G3) |
| Oracle crank timing (adapter + Op 4) | PA: move ≤ maxMoveBps (halved same-slot), funding cap (`AdminAndOracle.lean:50-62,117-137`); the Pyth branch states only the feedId pin, not freshness/conf (`OracleAdapter.lean` audit `:192-235`); **empty market: no clamp** | n/a |
| Liquidate healthy prize leg (Op 12) | PA: deployed per-leg guard `handleLiquidate_rejects_healthy_victim` (`TypedCoreExactRules.lean:739` @85709e4, built green, but still conditional on G6); **N** in Audit (no health premise, `LiquidateDsl.lean:54-134`); deployed `handleLiquidate_rejects_healthy_victim` (`TypedCoreExactRules.lean:739` @85709e4) is per leg | — |
| Mode-0 bankruptcy / ADL / buffer draw | PA: vault non-increasing, frozen rules, aggregate solvency; haircut bound unproved | N |
| Fronting / insurance drain | PA: aggregate conservation (C13); I→0 allowed by design | N: exits pay 0 |
| Wind-down / resolve / claim ordering | PA (main source only): pro-rata fixed at resolve, order-independent (`WindDown.lean:126-218`); same formula in deployed code (`SimpleOps.lean:298-303,454-456` @85709e4) | PA: no composed liveness |
| Insurance queue games (req/cancel/withdraw) | PA: owner-only frame `InsuranceCpi.lean:479-488`, rounding to pool; *unbuilt* | N: `CoreAccepts`-vacuous liveness |
| Vault queue games (req/cancel/settle/Op 9) | PA: Op 9 pays only the receipt owner, same-slot NAV (code); no Audit owner frame | **N**: exit gate + zero-pay burn |
| Dust / rounding / first depositor | PA: floor to pool, 1000 dead shares (insurance stated, vault code only) | PA: dust-leg revert (#236, deployed) |
| Account close / reap (Op 19) | PA (main source only) for portfolios; **market rent takeable** by anyone (trivial) | PA: #235 receipt-rent strand (deployed) |
| Aliasing (accounts, liqTok=vault, pfl dup) | PA (main source only): reject promises (`LiquidateDsl.lean:138-149`, `TradeAndLiq.lean:215-222`) | — |
| Token-2022 tricks | P by config: USDC classic, mint pinned to dex; G11 open | — |
| Hand-off (portfolio matcher bind, Op 22) | PA (main source only): owner-only `RefinesEv` (`Core/Audit/Core.lean`, `SetMatcherOwnerOnly`); nobody can bind a matcher to someone else's portfolio | — |
| Buffer-pool queue (Core Op 24/25 + module pool) | PA: Op 25 needs the pool PDA as `bufferAuth` (`BufferAndIns.lean:68-84`, backward only); the 2800-slot queue has no Audit promise | N |
| Reward pot claims (Reward Op 4) | PA: `ClaimQuotePayoutAndReceiptClose` (`Reward/Audit/Reward.lean:166`), backward only | N |
| Governance / Incentives | not deployed on r16 | — |

**Bounty-specific blockers** (in addition to #1–#9):
- **B-a** portfolio-level no-over-liquidation for cross portfolios (#4);
- **B-b** LP-side Op 23 price bound (#5);
- **B-c** global "no strand" theorem: for every reachable state and every owner, a keeper-only sequence exits each pool at its stated formula under adversarial interleaving (#3);
- **B-d** Pyth-branch freshness/confidence in the adapter promise. Today the Crank promise (`OracleAdapter` audit `:192-262`) and its reject promise (`:264+`) state freshness and confidence only for Custom feeds; the Pyth branch has the feedId pin only, even though the code checks `publishTime` (`OracleAdapter.lean:438`);
- **B-e** a haircut bound tied to compiled ADL (#8).

**Concrete exploit paths I see:** none that takes meaningful funds.
- Real strand and grief paths: vault exit gate, forced zero-pay burn, insurance I→0, dust-leg revert, market-rent reap.
- One suspected take vector, not traced: per-leg health on the cross prize.
