# DSL-fixable proof gaps: triage of every open percolator-lean gap against lean-svm's DSL (2026-12-21)
Percolator origin/main 6077f2b (lean-svm pin **66fe2cb**); lean-svm head **5487222** (origin/main). Post-pin = DslLiveness (#17), DslCpiTraceErr (#18), DslLifecycle +35 (mid-tx tombstone), Token-2022 170B ATA + PermanentDelegate reject. Every other Dsl* module is identical at the pin. Static read only (git show / archive); nothing built. Inputs: open issues, replacements.tsv (529 WEAKER, grouped by story), REVIEW-{17e495c,a8aa05c,68dc15a,33d2566,a759fa0,91efa2f,461d829}, REVIEW-6077f2b (the other agent's review, not yet committed), dsl-port.tsv, lean-svm #128.
**Grading rule (checked against the statements).**
- **Handler-record theorems** apply only to DSL-compiled ops (Core 6/7/8/14/22/24, Gov 5/10) or to ops portable at the pin (Core 4/16/19, and 9/21/25 on the Op 7 shape): `verify_prefix` / `Outcome`, `CpiUpdate2.verify_cpi_state`, `nonTarget_unchanged`, `backward_callee_ok`.
- **Entrypoint-level theorems** also work over hand-written dispatch: `DslLedger.MultiOpLedger.chainTrace_preserves_solvency`, the DslLiveness combinators, DslCpiTraceErr.
- **Key fact:** `Outcome` (HandlerContract:247) is `ok ↔ Enabled` ∧ an exact commit. So a DSL-compiled op gets a ∀-forward (iff) promise for free, yet every money promise today is backward (`coreOk = true →`): Core `VaultTransferPromise` (Ops 6–9 / 21 / 24 / 25), Vault 3 / 9 / 2, Reward 5 / 5, Gov P1 / P3.
- **Limits:**
  - `chainTrace_preserves_solvency` is ≤ only, over a fixed `L.keys` that must all be live and program-owned (so receipts / escrows that are created and reaped don't fit), one classic-SPL vault (`VaultPdaGuarded`), `serializeTx` = `defaultCpiHandler`.
  - DslLiveness takes each stage's ∀-forward as a hypothesis, over one `entrypoint`.
  - `MatcherCpiRead` / `backward_callee_ok` are backward only.
  - A port that changes bytes means new program ids (upgrade rule).

| # | gap | user story at risk | source | DSL fix (module · generic theorem · pin/head) | fixable now? | effort | audit LOC |
|---|---|---|---|---|---|---|---|
| C1 | Op 7 withdraw is backward only: no ∀ "owner-signed, amt ≤ cap, IM ok, legs fresh ⇒ succeeds, pays amt" | trader's own collateral exit | #200 S10; Withdraw.lean:154; 68dc15a | QueryCpiUpdate `verify_cpi_state` (Validates = iff) on `Impl.withdrawAction` · pin | YES at pin (freshness loop stays the `clock` arg, #15: its success comes from the hand spec `checkAllLegsFreshLoop_expIm`, PW:552) | M | +15 (iff form) |
| C2 | Ops 9 / 25 / 21 are hand-written and backward (insurance LP exit runs through Core Op 9; buffer exit; reward funding) | S01 / S02 / S14 exits | #200; dsl-port 9/21/25; a8aa05c §8 | port onto the Op 7 shape (raw `CpiUpdate2` + `.pda` `SplTransferCall`), then `verify_cpi_state` · pin | YES at pin (bytes change → new ids) | M | Audit ≈0; Impl −10..−30 (drops the 2nd custody guard `Kernels.checkDexVaultAndMint`) |
| C3 | Deposits 6 / 8 / 24 backward only | deposit liveness (low) | Cash.lean | same `verify_cpi_state` (already compiled) · pin | YES at pin | S | +5 (shared with C1) |
| C4 | Op 22: frame only implied via `RefinesEv`, explicit conjuncts dropped in 91efa2f | LP's `matcherCtx` can't be rebound by others (Op 23 counterparty) | 91efa2f §1 | `outcome_unchanged_of_apply_eq` + `words_apply_ne` (DslEvent has no packaged Ev `nonTarget_unchanged`) · pin | YES at pin | S | +4 |
| C5 | Op 16 ResolveMarket hand-written, backward | S08 / S09: resolve unlocks every claim | dsl-port 16 | DslBranch `BranchHandlerN` silent-Ev `verify_prefix` → `Outcome` iff (strict-cert `silentBranch2Entry`) · pin | YES at pin (bytes change) | M | Audit ≈−10; Impl +~20 |
| C6 | Op 19 CloseAccount backward; tombstone path uncompiled | rent reclaim (receipt rule c), #221 | dsl-port 19 | DslLifecycle `outcome_reclaimed` / `lamports_conserved` · pin; `midTx_tombstone_and_endOfTx_reclaimed` · head | PARTIAL at pin / YES post-pin | M | ≈0 |
| C7 | Op 4 UpdateOracle hand-written | oracle = named Price trust | dsl-port 4 | DslArith exact u64 / mulDiv + `VerifiedHandler` · pin | YES at pin (low value) | S–M | ≈0 |
| C8 | Op 12 Liquidate: no promise at all (20 / 21) | S05: liquidation only below MM at a fresh mark; flash-loan liquidation | 17e495c §2; #247 C2.4; ledger S05 (37) | none: needs #1 leg loops, #4 branches in loops, #11 trailing list, #2 ≥ 3 accounts + takeover, #6, #3 writes after CPI | NO (DSL). Promise over hand-written dispatch possible today (as 10 / 11 / 23) | L | +~100 |
| C9 | Op 11: no exact books, no clamp / freshness, no IM for both sides; header owner / `matcherCtx` not kept | S04 / S07 trader | 17e495c §1; ledger S04 (42), S07 (18) | DslMultiWrite 3 / 4 targets ✓, but #10 dup / #11 trail are outside `VerifiedHandlerN` / `dsl_entry` | NO (#10 / #11). Lift `dispatch_op11_bothIm`, `applyExecSpread_clamp_band` today | M | +~40 |
| C10 | Op 23: `limitPrice` / `maxQty` / side / fill unbound; counterparty unnamed | S04 / S15 taker | 17e495c §1 | DslTrailAndMatcher `matcherCpi_backward_ok` (∃ quote ∧ `validate` ok ∧ exact writes), backward only; `MatcherAssumption` decorative | PARTIAL (#12 / #10 / #11). The bound is the program's own `validate`: lift `handleTradeWithMatcher_binds_limit_and_buy` today | M | +~20 |
| C11 | Op 10: no settlement / bankrupt branch; `MktGlobalInv` / `InsRel` / `BufRel` dropped; witness has `posPnl = 0` | S05 / S06 / S09 | 17e495c §1; ledger S06 (60) | DslLoop + DslBranch, but branches inside loops missing (#1 / #4) | NO. Export the 3 already-proved `DM` fields now (0 proof) | S (export) / L | +10 |
| C12 | Ops 13 / 17: settlement promise; last-winner witness | S08 winner payout | 17e495c §7; ledger S08 (35), S09 (33); overlaps #249 | #1 residuals + #4 in loops | NO | M | ≈0 |
| C13 | No bucket ↔ SPL-vault ledger: `dexSolvent` is over the stored `vaultBalance`; no Genesis / trace in Core Audit | S07 / S10: vault never insolvent | #200 S10; #247 C3 | DslLedger `chainTrace_preserves_solvency` over hand-written dispatch (keys = [dex], contrib = `dexBucketSum`, `hOpStep` from each op's dex post + `splV1Flow`) · pin | PARTIAL: Op 12 VC missing; classic SPL only; Op 23 runs under `defaultCpiHandler` | M | +~30 |
| C14 | Header margin ledger is conditional: P6 assumes `sumOpenCachedIm ≤ totalIm`; `pflTotalsExact` stated for 10 / 11 / 23 only | S07: withdraw keeps IM (protects counterparties) | #245 residual; Withdraw.lean:178 | lean-svm `chainTrace_preserves` with an equality per-portfolio Inv (DslLedger `Solvent` is ≤ and cross-account, so it does not fit) · pin | PARTIAL: Op 12 + per-op conjuncts for 5 / 7 / 16 / 17 / 19 | M | +~20, removes the P6 antecedent |
| C15 | Buffer-charge provenance: `mktRulesFrozen` omits `buffer` / `cumBadDebtPaid` | S06 | ledger S06; #178 / #182 | per-op frame + the C13 trace machinery | PARTIAL (needs C8) | M | +~10 |
| C16 | Dispatcher-wide oracle-field frame | S11 | ledger S11 (1); `dispatchFrame` | footprint frames free for compiled ops (`nonTarget_*`); hand-written ops need per-op frames | PARTIAL | S | ≈0 |
| C17 | Token-2022 dexes: exact flow stated only for tok = SPL (`splV1Flow`); T22 traces lost | S12 T22 collateral | ledger S12 (68); #180; overlaps #250 | DslCpiEffect `backward_spl2022_ok_slots` · pin; 170B ATA, PermanentDelegate reject (857f221, f76bafc) · head | PARTIAL post-pin: no `.splTransfer2022` compile gate; Core would have to adopt `requireSafeCollateralMint` (bytes) | M–L | +~10 |
| C18 | Init Ops 0 / 2 / 5 backward; create uncompiled | genesis (S10) | dsl-port 0/2/5 | DslLifecycle create, backward only, no System model | NO (#7) | M | ≈0 |
| I1 | Insurance LP exit: no ∀ delayed / resolved exit; `minPayout` unpromised; `MktInsStepLaw` is a hypothesis (G5) | S01 | #200 S01; ledger S01 (39), S99, 7 untagged NAV rows | Insurance not ported; DslCpiEffect `calleeCall` is writes-before-CPI, backward only | NO (#3 ◐, #4, #7); C2 is the prerequisite | L | — |
| I3 | Core leak: insurance 2,250 / Vault W1–W3 2,199 Core lines in the audit closure | audit surface | #247 (12-20 comments); 33d2566 §3 | DslCpiEffect `CalleePostSpec` + `backward_callee_ok hPremise` (named callee contract) · pin; or state against Core Audit P5 / P7 under ∀ cpiH | PARTIAL (the restatement itself needs no DSL) | M | **−2,200 vault, −2,250 ins** |
| V1 | #253: no ∀ `WithdrawVaultSettles` (Op 3, pay = pro-rata / exitCap); no Op 9 / 2 forward; `delayed_settlement_of_ledger` vacuous with open legs | S03 vault LP exit (bounty money-out) | #253; 33d2566; ledger S03 (88) + 8 untagged | DslLiveness `composeLiveness4` / `delayedExitLiveness` · head (stages are hypotheses; a Core crank needs a two-program `Step`); Vault 0 / 10 DSL (#15 / #1 / #4 / #7 / #11) | PARTIAL post-pin (composition only); per-op forward = lift Verify `withdrawVault_cpi_settled` | L | +~40 |
| V2 | No share-sum / NAV / no-dilution invariant | S03 deposit value | 33d2566 §4 | NAV reads a Core portfolio, so it is not a token ledger; DslLedger does not apply | NO | L | +~30 |
| V3 | Reject-before-CPI kits (`TraceInv` ~395 + `PureAll` ~108 lines) | proof cost only | #128 #18 | DslCpiTraceErr `PreservesCpiTraceErr` / `PureErr` combinators (any SolanaM) · head | YES post-pin | S | 0 (Proofs −~300) |
| R1 | #254: no ∀ Settle (burnMode 0 / 1) / Claim; Settle / Start unframed; easy-arm NVs | S14 bidder exit (irrevocable bid) | #254; 461d829; ledger S14 (23) | Reward 0 / 5 DSL: Claim = PDA transfer + receipt reap (#3 + #7 combo), Bid = create (#7 / #4), Settle = branch + CPI (#4), PDA verify (#19) | NO (DSL); hand forward proof | L | +~40 |
| R2 | #254(c): `SPL(quoteVault) ≥ active + rollover + pending`; Σ receipts = `totalBids − claimed` | S14 | #254 | DslLedger `chainTrace_preserves_solvency` for the ≤ half · pin; Σ receipts needs a custom `chainTrace_preserves` Inv (reaped keys break `AllProgOwned`) | PARTIAL at pin | M | +~25 |
| R3 | Fee-funded Start (#151): `availMkt = 0` is a `defaultCpiHandler` artifact | S14 epoch funding | 461d829 §1 | `calleeCall` against Core `ClaimRewardBooksAndAuth` | PARTIAL (#3 ◐) | M | ≈0 |
| G1 | Gov: no Lock / Unlock success; P7 lacks `escrow.owner ≠ signer` (711); P5 "ledger" covers only Ops 5 / 10 | S13 voter's locked coins | REVIEW-6077f2b §2; ledger S13 (15) | Unlock = 1 write + PDA SPL → `VerifiedCpiEffectHandler` `.spl` (classic SPL strict-cert) → Validates iff · pin | YES at pin for Unlock (Gov not on mainnet); Lock PARTIAL (fresh escrow, #7 / #4) | M | +~20 |
| G2 | Gov Finalize / Veto backward although DSL-compiled | veto liveness | REVIEW-6077f2b §2 | `verify_prefix` / `Outcome` iff · pin | YES at pin | S | −30 (iff replaces the pairs) |
| M1 | Companion matchers: limit-cancel owner-signer, latched stop, EWMA band, AMM caps | S15 LP / taker | ledger S15 (13) | 1-target ops fit `VerifiedHandler`; AMM fills need #12 | PARTIAL (programs unported) | M | — |

Ledger coverage: all 529 WEAKER rows map to a row above. S01 / S02 / S99 → C2 / I1; S03 → V1 / V2; S04 / S07 / S15 → C9 / C10 / C14 / M1; S05 → C8 / C11; S06 → C11 / C15; S08 / S09 → C5 / C6 / C12; S10 → C1 / C13 / C18; S11 → C16; S12 → C17; S13 → G1; S14 → R1–R3; S16 (4) → not DSL. Untagged (17): 8 vault delayed-exit → V1, 7 pool NAV → I1, 1 each → C16 / V1.

## Do first (top 10: user money × fixable now × effort)
1. **C1 + C3, Ops 6 / 7 / 8 / 24 iff (YES at pin, M).**
   - *Audit:* in `Core/Audit/Withdraw.lean`, add `VaultTransferIff op …`: `coreOk = true ↔ (guard ∧ custody ∧ bounds ∧ IM ∧ legs fresh)` ∧ `runCore = if ok then exact post else c`.
   - *Proof:* `Query.CpiUpdate2.verify_cpi_state` on `Impl.withdrawAction` / `depositHandler`. `time` comes from a success lemma for `checkAllLegsFreshLoop` (next to PW:552); `after_ok` from the forward SPL step already proved for `op7_flat_withdraw_exists` (PCFWF:603).
   - *Witness:* the existing IM NV fixture (open leg).
2. **C2, port 9 / 25 / 21 on the Op 7 shape (YES at pin, M; new ids at the next round).**
   - *Impl:* one parameterized `Impl.vaultPayHandler` in `Core/Impl/Cash.lean` (the `depositHandler` pattern, `.pda .vault TAG_DEX_VAULT .dex bump`); `handle{WithdrawInsurance,WithdrawBuffer,ClaimReward} := runVault7 …`.
   - *Audit / Proofs:* promises become the iff from item 1. Delete `Kernels.checkDexVaultAndMint`.
   - *Witnesses:* the existing NVs. This is the Core half of the insurance-LP exit (I1).
3. **C5, Op 16 on `BranchHandlerN` (YES at pin, M).** `resolveMarketHandler` with 2 targets (dex, mkt): the two arms are `totalPosPnl ≠ 0` (plain resolve) and `= 0` (`resolvedDustSweep`); silent Ev, `dsl_entry`. `ResolveMarketTransitions` becomes `RefinesEv`-style plus the explicit dust / status conjuncts. Witness: the existing NV; add a resolve-after-stale success NV.
4. **C13, the bucket ↔ vault ledger (PARTIAL; do the 20-op half now).** In `Core/Audit/Ledger.lean`, define `L : LedgerSpec` (keys = [dex], contrib = `dexBucketSum`) and `CoreGenesis` from `InitDexGenesisAndVault`. Prove the `hOpStep` VC for each promised op from its existing dex-post / `vaultFrame4` / `splV1Flow` conjuncts. The `chainTrace_preserves_solvency` instance closes the moment C8 lands. State "classic SPL vaults only".
5. **C14, the header margin ledger (PARTIAL; same pass as 4).** Add `pflTotalsExact` pre → post to the Ops 5 / 7 / 16 / 17 / 19 promises (7: header only changes capital and the legs are untouched). Then `chainTrace_preserves` with Inv = ∀ pid-owned pfl, `pflTotalsExact` discharges the P6 antecedent at Withdraw.lean:178 (with C8).
6. **C4, the explicit Op 22 frame (YES at pin, S).**
   - *Audit:* re-add `∀ k ≠ pfl, live → accts' k = c.accts k` to `SetMatcherOwnerOnly`.
   - *Proof:* `outcome_unchanged_of_apply_eq` + `words_apply_ne`.
   - *Upstream nit (lean-svm):* add `nonTarget_unchanged` to DslEvent (the Ev twin).
7. **G1 + G2, Governance (YES at pin, M).**
   - *Unlock:* rewrite Op 2 as `VerifiedCpiEffectHandler` (`.spl` PDA effect, target escrow). Promise: `govOk ↔ owner signed ∧ escrow.owner = signer ∧ slot ≥ unlockSlot ∧ amt ≤ escrow.amount`, with SPL `vault → ownerTok` exactly `amt`. Witness: the P7 NV's real-PDA TransferChecked.
   - *Finalize / Veto:* turn P1 + P2 and P3 + P4 into iffs from `verify_prefix`.
8. **I3, the Core leak (PARTIAL, M, −4,450 audit lines).** Restate Vault W1–W3 and the insurance families E / H against a named Core contract: a `CalleePostSpec` whose `Post` is Core Audit `WithdrawInsuranceBooksAndAuth` / P5 / P7 under ∀ cpiH, or move them to a cross-program `Percolator/Audit/`.
9. **C6, Op 19 on `CloseWithTombstone` (YES post-pin, M).** At the next pin bump, `CloseAccountAuthAndRentReturn` becomes an iff with `midTx_tombstone_and_endOfTx_reclaimed` (also covers the #221 same-tx revival).
10. **V1, vault exit composition (PARTIAL post-pin, L).** At the next pin, state `WithdrawVaultSettles` (∀ matured receipt, `of_open`, pay = `exitCapPayout`) by lifting Verify `withdrawVault_cpi_settled`. Compose Op 5 → slot → Core Op 10 → Op 3 with `composeLiveness4` over a two-program `Step` (vault ∪ Core `dslTx`). Re-pair W1–W5.

## Blocked: needs lean-svm first (#128)
- **#1 leg loops / #4 branches inside loops:** Op 10 settle (C11), 12 (C8), 13 / 17 (C12), Op 7's freshness walk (#15: `withPreRead` has no clock).
- **#10 dup in `VerifiedHandlerN` / `dsl_entry`, #11 trail inside `Query` (+ optional flag-gated account):** 11 / 12 / 23, Reward Settle.
- **#12:** `MatcherAssumption` is decorative; need a forward, a named counterparty premise, and a before / after balance read (Op 23, Reward Bid).
- **#3:** writes after CPI, a `.splTransfer2022` compile gate, and forward callee theorems. These block Vault 3 / 9, insurance, Reward Start (C17, I1, R3).
- **#6:** per-op ledger VCs for `VerifiedHandlerN` / `Branch` / `CpiEffect`, dynamic key sets (created / reaped receipts, escrows), equality ledgers, Token-2022 vaults (C13 / C14 / R2 / G1 ledger).
- **#7:** System create model + compile gate: Ops 0 / 2 / 5, Bid, Lock, Vault receipts.
- **#19:** in-program PDA check (Reward ~396 lines; Gov Ops 0 / 1 / 4 / 6 / 8).
- **Gov 6077f2b candidates:** #20 exact-size `AccountSpec`, #21 sub-word writes.
- **#17 / #18:** done on lean-svm main, still unpinned. Also: the `Dsl*Test` modules are in no root and there is no CI.

## Not DSL-related (fix elsewhere)
- **#252:** insurance dilution at `I + F`. A program design fix: price deposits at `I`, or gate them while `F > 0`. **#235:** a model gap (loads past `data_len`).
- **#227 / #229:** native deletion, `NativeAccounting`, external-step reaping. lean-svm model; 752db84 (post-pin) moves reaping to end of tx, but `AgaveExternalIxStep` still has no reap rule.
- **#220 / #176:** the vacuous 6-program refinement. Superseded by #247 cross-program Audit (I3).
- **S16 (4 rows):** certified ELF entrypoint. lean-svm #124 / #127 (R1 facts-as-data, R3).
- **#203 / #206 / #231 / #232 / #240 / #171:** Verify size and architecture. #206's `OpContract` iff + frame is exactly `Validates` + footprint frames for DSL-compiled ops, so it is subsumed by #247.
- **Third-party (emberian, not action items):** #250 overlaps C17, and PermanentDelegate is rejected post-pin (f76bafc); #249 overlaps C12 and #252.
