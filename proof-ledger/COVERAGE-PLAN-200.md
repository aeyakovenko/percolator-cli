# Coverage plan for #200: 559 WEAKER rows → a few generic theorems

Baseline: percolator-lean 77c3989. Verify = 34,193 LOC; owner cap = 40,000. Ledger: 559 WEAKER rows.

Per-row assignment: [`COVERAGE-PLAN-200.rows.tsv`](COVERAGE-PLAN-200.rows.tsv).
The assignment is a **heuristic** classification by row name and story (regex). It was spot-read for the helper, witness, forward, ledger and MktInsStepLaw clusters, but not checked statement by statement. Expect a few percent of rows to be misfiled.

**Bottom line:**
- At today's per-handler proof density, covering all 559 rows costs about 65K–80K LOC, well over the 40K cap.
- The backward-only part (A/B/D/E/F/G6 + deletions, 429 rows) lands at about 42–46K, or about 38–42K if the duplicate Layer-0 specs are really merged into the per-opcode contracts. That merge is unmeasured.
- The forward cluster C (130 rows) fits only if most of the forward machinery moves into lean-svm, where it does not count toward Verify, or if C is cut to the exit-critical opcodes.

## The central idea: one per-opcode contract, many generic theorems

Today each guarantee is proved again along its own path through the handler: backward spec, forward witness, frame, trace lemma, fixture.
The proposal is to prove one record per opcode, once, and derive the rest generically:

```
structure OpContract (prog) (op) where
  Enabled : Chain → Tx → Prop          -- decidable guard, on chain data
  Spec    : Chain → Tx → Chain → Prop  -- exact committed effect (all modes / branches inside)
  Foot    : Tx → List FieldSpan        -- write footprint (Batch 2 OpKeeps walls)
  iff     : dispatch ok c tx c' ↔ Enabled c tx ∧ Spec c tx c'   -- serializeTxWithCpi, AgaveTxBounds, CPI policy
  frame   : dispatch ok c tx c' → Kept (Foot tx) c c'
```

**Opcode count (measured on the 77c3989 dispatchers): 80 handlers.**
- Core 21, Governance 11, Incentives 9, Vault 10, Insurance 6, LimitMatcher 6, Reward 5.
- OracleAmm 4, EwmaOracle 3, Matcher 3, OracleAdapter 2.

**CPI.** About 41 of the 80 reach a CPI primitive (heuristic call-graph grep).
- Most of those CPIs are System/SPL calls, which `ExitStep`'s `defaultCpiHandler` already models.
- About 15 make a **cross-program** CPI. These cover deposits/withdrawals of insurance, buffer and collateral, the vault deposit/withdraw/takeover/AMM-exit/settle, Core `ClaimReward`, `TradeWithMatcher`, the Liquidate fee transfer, and the oracle cranks.
- For these 15, `iff` cannot hold without a linked-callee model: the forward direction needs the callee's success, and the backward direction needs its effect.
- This is exactly what bounded Batch 2: the vault withdraw was limited to zero payout because `defaultCpiHandler` rejects the Core CPI, and Op 12 was excluded from the frames because of its fee-transfer CPI.
- Today the backward specs hold only modulo layout and CPI-contract premises. Discharging the caller-writable premise alone for two handlers cost 248 LOC (#201).
- **Cross-program CPI composition is the main per-case cost and the main risk.** It needs one generic `LinkedCpi` lemma (caller contract × callee `OpContract` → composed step) plus a per-pair instance.

## Clusters (559 rows)

| Cluster | Generic theorem (statement shape) | Rows | Stories | Mechanical from existing specs? |
|---|---|---:|---|---|
| **C: G3 forward schema** | `Enabled op c tx → ∃ c', ExitStep dispatch c tx c' ∧ Spec op c tx c'` (from `iff`), plus `exit_trace` (each `Spec` re-establishes the next `Enabled`) | 130 | S01 15, S02 6, S03 17, S04 18, S05 11, S08 10, S09 23, S10 10, S13 5, S14 12, S15 1, S99 2 | **No.** This is the expensive cluster; see the cost tiers below. Trade/liquidation modes 0–4, partial/ADL and off-mark (#199) each live inside one `Spec`. |
| **B: G1 WaveHandlers** | `Inv c → dispatch ok → Inv c'` for one global `Inv`: buffer-counter provenance (#178/#182), Token-2022 owner pins (#180), oracle fields frozen except Op 4 (#139, Op 12 included), fronted-debt, fullInv, gov/inc/reward DB invariants. Trace invariants follow by one induction. | 120 | S06 37, S12 47, S13 9, S08 9, S03 5, S14 4, S07 3, S11 2, other 4 | Frame conjuncts: yes, via `frame` and Batch 2 `OpKeeps`. Value conjuncts: a pure `Spec → Inv` lemma per opcode. |
| **A: G2 RefinesStep** | `dispatch ok → CoreStep (abs c) (abs c')`, and `Percolator6Step` for the modules. Every CoreWorld/6World promise lifts by `trace_refines`: flat exit, conservation, custody NI, multi-DEX, bounty, vault solvency. | 30 | S10 15, S08 9, S07 3, S03 2, S02 1 | Yes, given `Spec`: a pure `Spec → Step` per opcode. The 9 S08 haircut/debt rows first need prices/PnL in CoreWorld (G10). |
| **E: G5 MktInsStepLaw** | `Core.dispatch ok → MktInsStepLaw` for 21 ops: the insurance projection of A. Removes the hypothesis from `combinedInsTrace_refines_insPoolTrace` and `ins_lp_share_conservation_compiled`. | 14 | S01 12, S02 2 | Yes, as a corollary of A. |
| **D: G4 share-ledger refinement** | `PercolatorVault.dispatch ok → VaultStep (absV …)`, and the same for the ins/buf pool share ledger. Gives no-dilution, queued-exit exact payout, payout ≤ spot equity, queue NI, takeover and Op 9. | 43 | S03 36, S01 5, S99 2 | Mostly. The reducing-fill / AMM-exit step (Ops 7/8/9, cross-program) is the hard part. |
| **F: per-opcode exact rules** | Corollaries of a specific `Spec`. `iff` gives every refusal (no-loop, minPayout, bothIm reject, signer/guard checks). The remaining pure arithmetic: spread band, side-pay, funding+snap, `SlotLiqSeq.totalFee_*` fee bounds, EWMA band, OCO sync, latched stop. | 94 | S05 18, S03 17, S04 13, S01 12, S07 12, S15 11, S09 5, other 6 | Yes. Most kernels exist as Layer-0 kernel specs. |
| **G6: certified ELF** | One `CheckedArtifact` instance lifting each `OpContract.iff` to the deployed entrypoint | 8 | S16 8 | Outside A–E; needs the lean-svm artifact check. |
| **W: witnesses / fixtures** | One non-vacuity instance per generic theorem (`Enabled` satisfiable from genesis) replaces them. | 45 | all | — |
| **H: helper lemmas** | Internal steps of deleted proofs (`CounterTrade.*`, `DmpLift.*`, `stage*`, trails). Subsumed, nothing to restate. | 75 | S06 19, S12 20, S01 12, S03 9, other 15 | — |
| **Total** | | **559** | | |

## Rows that genuinely need per-case work

- **The ~15 cross-program-CPI opcodes (C, D, part of B):** one `LinkedCpi` instance per caller/callee pair. Batch 2 could not do these and narrowed scope instead.
- **Pure `Spec` lemmas (F):**
  - S05 `SlotLiqSeq.totalFee_*` (7), fee bounds over a same-slot liquidation sequence;
  - S07 spread band / side-pay / funding-snap (G8) / ADL-guard iff (~10);
  - S04 #159/h2b both-leg IM (~8);
  - S15 EWMA / OCO / stop (~11).
- **S08 haircut/debt (9):** need G10 first.
- **S03 Ops 7/8/9 AMM exit (~7):** D's reducing-fill step.

## Cost tiers (measured on Batches 1–2)

| Tier | Examples | Measured | Count of the 80 | Forward-half LOC |
|---|---|---|---:|---:|
| Simple (no cross-program CPI, one branch) | ins/vault cancel, init, close | ins cancel ~70 + kit share; vault cancel ~70 + `FwdBase` share | ~30 | ~150 each → 4.5K |
| Medium (reads, arithmetic, System/SPL CPI) | ins request 266+289 for 2 ops incl. kit; vault request 179 + `Base`/`Pfl` share | ~250–350 | ~25 | ~300 each → 7.5K |
| Complex (multi-mode or cross-program CPI) | mode-1 full close alone 1,411 (of which ~850 is reusable kernel kit); vault zero-payout withdraw ~500 + shared 575 | 600–1,400 | ~25 | 600–1,200 → 15K–30K |

Backward/chain-level restatement (needed by A/B/E/F): Batch 2's Core frames cost 2,315 LOC for 20 Core ops, about 115 per op.

## LOC estimate vs the 40K cap

| | Backward-only (A,B,D,E,F,G6,W,H: 429 rows) | + forward C (130 rows) |
|---|---:|---:|
| Today | 34,193 | |
| Chain-level restatement, 80 ops × ~115, less the ~2.3K Core frames reused | +6,900 | |
| Pure `Spec → Step` / `Spec → Inv` lemmas, 80 × ~45 | +3,600 | |
| Generic theorems A/B/C/E + `LinkedCpi` + G6 + W | +1,800 | |
| D + F + G10 | +2,000 | |
| Deletions: conditional bridges, fixtures, companion-footprint duplicates (Batches 1/2) | −1,700 | |
| **Subtotal, measured costs** | **~46.8K** | |
| Duplicate Layer-0 specs merged into `OpContract` (**unmeasured assumption**: 20–25% of 18,182) | −4,000 | |
| **Backward-only total** | **~42–46K** | |
| Forward halves by tier (4.5K + 7.5K + 15K–30K) | | +27K–42K |
| Batch 1/2 forward leaves replaced by instances | | −4,600 |
| **Full coverage total** | | **~65K–80K** |

What the Batch 1/2 (#203) files become under this plan:
- Forward leaves (~4.6K): `PromiseVaultDelayedExitFwd*`, `PromiseInsBuf*`, `PromiseCoreKernelFwdA/B/C`, `PromiseCoreTrade(Prefix)Fwd`, `PromiseCoreWindDown*Fwd`, `PromiseGovIncRewardFwd(Kit)`, `PromiseCertifiedForward`. They become `OpContract` forward instances. Their hardcoded byte offsets (155 raw reads in the vault files), the FlatNav / zero-payout / full-close-only scopes and the duplicate clock/mulDiv kits disappear.
- Core frames (2,315): kept as `OpContract.frame`.
- Companion footprints A–D (846): kept as `frame` for the companion opcodes (~400).
- Conditional bridges (~1K): deleted.
- Fixtures (~0.3K): replaced by W.

## Recommendation

1. **Do the backward-only programme first.** It covers 429/559 rows (A, B, D, E, F, G6, W, H). Measure the Layer-0 merge on one handler family (insurance: `AbstractInsuranceSpecs*`, 8 files / 1,937 LOC) before committing to the cap. If the merge saves less than ~2.5K, this programme alone exceeds 40K.
2. **Keep C within the cap by moving the forward machinery into lean-svm**, where it does not count toward Verify: the `svm_fwd_step` automation, a generic chain-level readback, and `LinkedCpi`. Write forward instances only for the exit-critical opcodes:
   - Core `WithdrawCollateral`, `Trade` reduce/close, `Liquidate`, `ClaimResolved`, Ops 10/13/14/16/19;
   - Insurance/buffer `Withdraw`;
   - Vault `WithdrawVault` (paying), `CancelWithdrawVault`, `RequestWithdrawVault`;
   - Reward `ClaimQuote`.

   That is about 14 opcodes. At the complex tier that is ~10–14K, so it fits only with the kit outside Verify.
3. **Order:**
   1. Core `OpContract` (21), which unlocks A, B and E for Core;
   2. `LinkedCpi` + the insurance/vault pairs;
   3. D;
   4. G6;
   5. G10 and the S08 lifts.
