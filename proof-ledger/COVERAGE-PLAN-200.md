# Coverage plan for #200: 559 WEAKER rows → a few generic theorems

Baseline: percolator-lean 77c3989, Verify = 34,193 LOC, owner cap = 40,000. Ledger: 559 WEAKER rows.
Per-row assignment: [`COVERAGE-PLAN-200.rows.tsv`](COVERAGE-PLAN-200.rows.tsv).
The assignment is a heuristic classification by row name and story; it was not checked row by row against each statement.

## The central idea: one per-opcode contract, many generic theorems

Today every guarantee is proved again along its own path through the handler (backward spec, forward witness, frame, trace lemma, fixture).
That repetition is where the 400K → 34K reduction lost rows, and where Batches 1 and 2 are growing back per-case.

The proposal is to prove one record per opcode, once, and derive the rest generically.
There are about 65 opcodes: Core 21, Insurance 7, Vault ~10, Gov/Inc/Reward ~12, companions ~15.

```
structure OpContract (prog) (op) where
  Enabled   : Chain → Tx → Prop          -- decidable guard, on chain data
  Spec      : Chain → Tx → Chain → Prop  -- exact committed effect (all modes / branches inside)
  Foot      : Tx → List FieldSpan        -- write footprint (Batch 2 OpKeeps walls)
  iff       : dispatch ok c tx c' ↔ Enabled c tx ∧ Spec c tx c'   -- on serializeTxWithCpi, AgaveTxBounds
  frame     : dispatch ok c tx c' → Kept (Foot tx) c c'
```

- The backward half of `iff` is the existing Layer-0 backward handler specs, restated on chain data.
- The forward half is the existing forward kit (`LocalTxSetup`/`ExitStep`, used by Batch 2).
- `Spec` is per opcode and irreducible. Every row below is then either a generic theorem over the family or a pure (stateless) lemma about some `Spec`.

## Clusters (559 rows)

| Cluster | Generic theorem (statement shape) | Rows | Stories | Mechanical from existing specs? | New LOC (est.) |
|---|---|---:|---|---|---:|
| **C: G3 forward schema** | `Enabled op c tx → ∃ c', ExitStep dispatch c tx c' ∧ Spec op c tx c'` (from `iff`), plus `exit_trace`: a list of steps, each `Spec` re-establishing the next `Enabled`, gives an `ExitTrace` | 135 | S01 15, S02 7, S03 15, S04 20, S05 11, S08 10, S09 24, S10 11, S13 3, S14 16, S15 1, S99 2 | Partly. The backward half exists. The forward half needs the kit per opcode: Batch 2 shows ~70 LOC for a simple op (cancel) and 150–550 for request/withdraw/trade. Trade and liquidation modes 0–4, partial/ADL and off-mark (#199) all live inside one `Spec` each. | 400 generic + per-op forward halves (see total) |
| **B: G1 WaveHandlers** | `Inv c → dispatch ok c tx c' → Inv c'` for one global `Inv`: buffer-counter provenance (#178/#182), Token-2022 owner pins (#180), oracle fields frozen except Op 4 (#139, Op 12 included), fronted-debt, fullInv, gov/inc/reward DB invariants. Trace invariants follow by one induction. | 117 | S06 37, S12 47, S13 9, S08 9, S03 5, S07 3, S11 2, others 5 | Yes for frame-type conjuncts: `frame` + Batch 2 `OpKeeps` does most of it. Value-type conjuncts (counters, debt) need a pure `Spec → Inv` step per opcode, ~25 LOC each. | 300 generic + 65×25 |
| **A: G2 RefinesStep** | `dispatch ok c tx c' → CoreStep (abs c) (abs c')` (Core) and `Percolator6Step` (the 5 module programs). Every CoreWorld/6World model promise lifts by `trace_refines`: flat exit, conservation, custody NI, multi-DEX, bounty-not-claimable, vault solvency, haircut ≤ debt. | 30 | S10 15, S08 9, S07 3, S03 2, S02 1 | Yes, given `Spec`: a pure lemma `Spec → Step` per opcode. **Not** for S08 haircut/debt rows: those need CoreWorld to carry prices and PnL first (G10), about +400. | 300 generic + 65×20 + 400 (G10) |
| **E: G5 MktInsStepLaw** | `Core.dispatch ok → MktInsStepLaw` for all 21 ops, as the insurance-field projection of A. Removes the hypothesis from `combinedInsTrace_refines_insPoolTrace` / `ins_lp_share_conservation_compiled`. | 14 | S01 12, S02 2 | Yes: a corollary of A, with 21 one-line cases. | 200 |
| **D: G4 vault ledger** | `PercolatorVault.dispatch ok → VaultStep (absV c) (absV c')`, from which the PromiseVaultLp model gives no-dilution, queued-exit exact payout, payout ≤ spot equity, queue NI, takeover and Op 9 | 43 | S03 36, S01 5, S99 2 | Mostly. The backward vault specs exist. The hard part is the reducing-fill / AMM-exit step (Ops 7/8/9), now an assumption of the LP exit game. | 800 |
| **F: per-opcode exact rules** | Corollaries of a specific `Spec`. The `iff` gives every refusal (`¬Enabled → error`: no-loop, minPayout, bothIm rejection, signer checks). A few pure arithmetic lemmas remain: spread band, side-pay bound, fee/slack bounds, EWMA band, OCO sync, latched stop. | 81 | S07 12, S03 17, S01 12, S04 11, S05 11, S15 11, S09 4, others 3 | Yes. Most kernels already exist as Layer-0 kernel specs. | ~800 |
| **G6: certified ELF** | One `CheckedArtifact` instance lifting every `OpContract.iff` to the deployed ELF entrypoint: `core_entrypoint_*`, `entry_opcode_iff`, certified payment / delayed existence | 8 | S16 8 | Outside A–E. Needs the lean-svm artifact check (G6). | 300 |
| **W: witnesses / fixtures** | Not theorems to keep. One non-vacuity instance per generic theorem (`Enabled` is satisfiable from genesis) replaces all of them. | 49 | all | — | 300 |
| **H: helper lemmas** | Internal steps of deleted proofs (CounterTrade.*, DmpLift.*, stage*, trail/fixture parts, …). Subsumed; nothing to restate. | 82 | S06 19, S12 20, S01 12, S05 10, S03 9, others 12 | — | 0 |
| **Total** | | **559** | | | |

## Rows that genuinely need a per-case theorem

These are pure lemmas about a `Spec`, or multi-transaction arithmetic. Each is a short stateless proof, not a handler proof.

- S05 `SlotLiqSeq.totalFee_*` (7): fee bounds over a same-slot liquidation sequence. This is arithmetic over the liquidation `Spec`, ~150 LOC total.
- S07 spread band / side-pay / funding-snap (G8) / ADL-guard iff (~10): properties of the trade, liquidation and oracle `Spec`s.
- S04 #159 / h2b both-leg IM (~8): a conjunct of the trade `Spec` (the IM gate); the refusal comes from `iff`.
- S08 haircut / debt bounds (~9): need prices/PnL in CoreWorld (G10) before A can lift them.
- S15 EWMA band / OCO sync / latched stop (~11): companion `Spec` properties.
- S03 Op 7/8/9 AMM exit (~7): the reducing-fill step of D. This is the hardest remaining proof.

## What in Batches 1 and 2 (#203 slop) is replaced

| Current files | LOC | Fate |
|---|---:|---|
| Forward leaves: `PromiseVaultDelayedExitFwd*` (6), `PromiseInsBuf*` (2), `PromiseCoreKernelFwdA/B/C`, `PromiseCoreTrade(Prefix)Fwd`, `PromiseCoreWindDown{Cranks,Ops}Fwd`, `PromiseGovIncRewardFwd(Kit)`, `PromiseCertifiedForward` | ~4,600 | Become the forward halves of `OpContract.iff`. The hardcoded byte offsets (155 raw reads in the vault files), the FlatNav / zero-payout / full-close-only scopes and the duplicate clock/mulDiv kits (`fwd_pvClock`/`fwd_clock`, `fwd_payout`/`fwd_md`) go away. About 40% is reusable kit. |
| Core frames: `PromiseCore{Kernel,Trade,Handler,Simple,Slot,Matcher}Footprints`, `MatcherLoops/Trade`, `OracleFrame`, `BufferProvenance`, `FullFrame` | 2,315 | Keep `OpKeeps` + walls as `OpContract.frame` (~900). The 17/20-opcode headline theorems become corollaries of B (including Op 12). |
| Companion footprints A–D | 846 | Become `frame` for the companion opcodes (~400 kept). |
| Conditional bridges: `PromiseCoreCompiledBridge`, conditional halves of `PromiseCoreFlatExit/CustodyNi/MultiDex/Conservation/OutageWindDown`, `PromiseToken2022Trace` | ~1,000 | Replaced by A / B; their premises (WaveHandlers, RefinesStep) are discharged. |
| Fixtures: `close_witness`, `TradePrefixFwd` fixture defs, … | ~300 | Replaced by W (one non-vacuity instance per schema). |
| Layer-0 overlapping backward specs (several per handler: `_spec`, `_exact`, `_refines_gen`, `tx_*`) | part of 18,182 | One backward half per opcode. Estimated 20–25% of Layer 0 removable. |

## LOC estimate vs the 40K cap

| | LOC |
|---|---:|
| Today | 34,193 |
| + generic theorems A/B/C/E + G6 + W | ~1,500 |
| + per-opcode contracts (65 × ~130: forward half, chain-level restatement, frame) | ~8,500 |
| + per-opcode pure lemmas (`Spec → Step`, `Spec → Inv`: 65 × ~45) | ~2,900 |
| + D (vault ledger) + F (exact-rule lemmas) + G10 (prices in CoreWorld) | ~2,000 |
| − Batch 1/2 per-case files replaced (table above, net of the parts kept) | ~−6,500 |
| − duplicate Layer-0 specs merged into `OpContract` (20–25%) | ~−4,000 |
| **Estimated total** | **~38,500** (range 36K–41K) |

The plan fits the cap only if the duplicate Layer-0 specs are actually merged into the contracts as part of the work.
Adding contracts on top of today's Layer 0 lands at about 42–43K.

Order:
1. Write `OpContract` for the 21 Core opcodes: discharges A, B, C and E for Core and covers ~60% of the rows.
2. Module opcodes (Ins / Vault / Gov / Inc / Reward).
3. D (vault ledger).
4. G6 (certified ELF).
5. G10 (prices in CoreWorld) and the S08 haircut/debt lifts.
