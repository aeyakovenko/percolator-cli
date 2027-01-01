#!/usr/bin/env python3
"""Write proof-ledger/replacements.tsv from the reviewed verdicts below.

  python3 proof-ledger/make_replacements.py [<rev>]     (default origin/main)

Verdicts are the human review recorded in REVIEW-<sha>.md. This script only pins them:
each replacement name gets `@fingerprint` (statement + transitive definition hash at <rev>),
and an entry that still exists but changed gets `reviewed_fp`. If upstream later edits a
replacement (or the changed entry again), the checker reports the row as unreviewed.
Re-run after a re-review; do not re-run just to silence the checker.
"""
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts"))
import proof_ledger as pl  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
REV = sys.argv[1] if len(sys.argv) > 1 else "origin/main"
V = "Percolator.Verify."
TBSA = V + "TypedBufferShortfallAccounting."
K = "AbstractBufferShortfallKernels."
AB = "AbstractBufferShortfall."
TOP = V + "TypedTokenOwnerPin."

R = []  # (old, [new...], verdict, reason)


def add(old, new, verdict, reason):
    R.append((old if old.startswith("Percolator") else V + old, new, verdict, reason))


# ---------------- TypedBufferShortfallAccounting (deleted b1cd24e) ----------------
A_ISSUE = "#182 (open): leg not pinned — residual of #178 after 1eb37a8; see proof-ledger/REVIEW-1eb37a8.md"
B_ISSUE = "#179 (closed by 1eb37a8)"
I175 = "#175 (open): DexHasVaultSpl/TradeDexHasVaultSpl/hVaultSpl require EVERY progId DEX to have a classic-SPL vault, so one permissionless Token-2022 InitDex voids it; the 1fe22d9 premise (w.Inv c) only constrained w.dexKey"
LEGGAP = ("legIdx is existential: SettlementExact holds for SOME leg of the victim portfolio, not the leg on this market "
          "(1fe22d9 TransactionSettlementOrigin pinned the findLegLoop leg for the market's marketId and this tx's settleAndRefreshLeg call)")
LIQ = "AbstractCoreLiqBridge.liq_commit_effect"
CDL = "AbstractCoreOp13.clearDeadLeg_commit_effect"
TRC = "AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation"
REC = "AbstractBufferShortfall.compiled_core21_trace_records_events"
PROV = "AbstractBufferShortfallProv.abstractCore21TaggedStep_shortfall"
NB = "AbstractBufferShortfall.compiled_core21_nonbankrupt_ops_never_charge_buffer"
add(TBSA + "CounterLiquidation.compiled_liquidation_charge_effect", [LIQ], "WEAKER",
    "1eb37a8: commitTx-level `∃ legIdx sf, (liqIxMode ix = 1 → sf = 0) ∧ SettlementExact m pV.hdr (pV.legs legIdx) sf ∧ ChargeEffect m m' sf` "
    "(victim pV, liquidated market m). Residual: " + LEGGAP + "; plus hVaultSpl " + I175 + ". " + A_ISSUE)
add(TBSA + "compiled_clearDeadLeg_charge_effect", [CDL], "WEAKER",
    "1eb37a8: commitTx-level `∃ legIdx sf, SettlementExact m p.hdr (p.legs legIdx) sf ∧ ChargeEffect m m' sf`. Residual: " + LEGGAP + ". " + A_ISSUE)
add(TBSA + "clearDeadLeg_charge_effect", [CDL], "WEAKER", "pre-commit form of compiled_clearDeadLeg_charge_effect; same residual. " + A_ISSUE)
add(TBSA + "transaction_settlement_origin", [LIQ, CDL], "WEAKER",
    "origin now = SettlementExact on the victim portfolio of this tx (both commit effects). Residual: " + LEGGAP + ". " + A_ISSUE)
add(TBSA + "CompiledBufferStep.extract", [REC, PROV], "WEAKER",
    "1eb37a8 restores 1-to-1 extraction: CompiledCore21ShortfallTrace steps carry StepRecordsEvent (actual CompiledCore21TaggedStep c₁ c₂, "
    "e = ⟨sf, m.buffer⟩, StepShortfallProvenance) and non-bankrupt kinds record sf = 0. Residual: for Op12-mode0/Op13 StepShortfallProvenance only says "
    "`sf = 0 ∨ ∃ kP p legIdx, w.portfolios kP = some p ∧ SettlementExact m p.hdr (p.legs legIdx) sf` — ANY portfolio and leg of the pre-world, "
    "not this step's victim on this market (1fe22d9 StepOriginSpec: this tx's TxSlotBundle + TransactionSettlementOrigin). " + A_ISSUE)
add(TBSA + "CompiledBufferStep.event_spec", [REC, PROV], "WEAKER", "as extract. " + A_ISSUE)
add(TBSA + "CompiledBufferTrace.provenance", [REC, TRC], "WEAKER",
    "every recorded event is pinned to an actual compiled step (by construction of CompiledCore21ShortfallTrace); provenance content as extract "
    "(∃ any portfolio/leg, not the step's victim leg). Also op6-9/24/25/12 trace steps need DexHasVaultSpl " + I175 + ". " + A_ISSUE)
add(TBSA + "buffer_shortfall_trace_conservation", [TRC, REC], "WEAKER",
    "MIXED: 21-op coverage, conservation over the recorded log, `∀ ke ∈ log, ¬ IsBankruptcyOp ke.1 → shortfall = 0`, modular counter; "
    "provenance is in the trace type (StepRecordsEvent) with the extract residual (∃ any portfolio/leg). " + A_ISSUE)
add(TBSA + "CompiledBufferTrace.counterTrace", [TRC], "SUBSUMED-HELPER",
    "modular cumBadDebtPaid correspondence over the recorded log is a conjunct of the trace theorem")
add(TBSA + "counterTrace_modular", [TRC], "SUBSUMED-HELPER",
    "arithmetic over CounterTrace; folded into the trace theorem's induction")
add(TBSA + "counter_certificate_trace_conservation", [TRC], "SUBSUMED-HELPER",
    "certificate-only (assumed per-step counters) version; strictly subsumed")
add(TBSA + "compiled_settle_counter_certificate", [K + "compiled_settle_charge_effect"], "SUBSUMED-HELPER",
    "kernel settle certificate; compiled_settle_charge_effect (ChargeEffect ∧ SettlementExact) is unchanged")
add(TBSA + "compiled_takeover_counter_frame", ["AbstractBufferShortfall.compiled_takeover_counter_frame"], "WEAKER",
    "1eb37a8 restores the commitTx frame (handleLiquidate, liqIxMode ix = 1 → market buffer and cumBadDebtPaid unchanged). "
    "Only gap: premise hV : TradeDexHasVaultSpl progId c — " + I175 + ". " + B_ISSUE)
add(TBSA + "nonbankrupt_ops_never_charge_buffer", [NB, "AbstractCoreOp10Op11.refresh_commit_effect",
     "AbstractCoreOp10Op11.trade_commit_effect", "AbstractCoreOp23.matcher_commit_effect",
     "AbstractBufferShortfall.compiled_takeover_counter_frame"], "WEAKER",
    "1eb37a8: hNB is now the opcode/mode tag `¬ IsBankruptcyOp kind` (dischargeable), buffer conjunct restored for non-buffer-admin kinds, "
    "covers all 19 non-bankrupt ops + Op12 mode 1. refresh/trade/op23 branches EQUIVALENT (no extra premise). Mode-1 branch needs "
    "TradeDexHasVaultSpl " + I175 + ". " + B_ISSUE)
add(TBSA + "compiled_writeOff_counter", [K + "compiled_writeOff_counter"], "EQUIVALENT", "two conjuncts folded into ChargeEffect (same def)")
add(TBSA + "compiled_bankruptcy_settle_buffer_charge_exact", [K + "compiled_bankruptcy_settle_buffer_charge_exact"], "EQUIVALENT",
    "dropped conjuncts `charge = min ..` / `uncovered = ..` are the let-definitions themselves (rfl)")
add(TBSA + "compiled_firewall_counter", [K + "compiled_bankruptcy_firewall_buffer_charge_exact"], "SUBSUMED-HELPER", "now private; content in the exact firewall theorem")
for h in ["winner_counter_frame", "tail_counter_frame", "fin_counter_frame", "chargeEffect_zero"]:
    add(TBSA + h, [K + "compiled_settle_charge_effect"], "SUBSUMED-HELPER", "internal step of compiled_settle_charge_effect (unchanged)")
add(TBSA + "compiled_firewall_sibling_frame", ["Percolator.Core.Kernels.Specs.settleFirewallLoss_spec",
                                               AB + "cross_bankruptcy_sibling_lockedMm_isolated_and_order_witness"], "SUBSUMED-HELPER",
    "whole sibling-leg frame is `c.other_leg` of settleFirewallLoss_spec (unchanged); headline keeps lockedMm/posPnl")
add(TBSA + "cross_bankruptcy_sibling_frame_and_nat_order", [AB + "cross_bankruptcy_sibling_lockedMm_isolated_and_order_witness"], "STRONGER",
    "Nat-arithmetic order example replaced by a kernel-checked execution of the compiled firewall in both orders")
add(TBSA + "compiled_depositBuffer_counter_frame", [NB, "AbstractCorePoolOps.compiled_op24_refines_abstract"], "WEAKER",
    "1eb37a8: stated directly — CompiledCore21TaggedStep.op24 has kind bufferAdmin, ¬ IsBankruptcyOp, so " + NB.split(".")[-1] +
    " gives cumBadDebtPaid unchanged at commitTx (the 1fe22d9 frame). Only gap: op24 needs hV : DexHasVaultSpl " + I175)
add(TBSA + "compiled_withdrawBuffer_counter_frame", [NB, "AbstractCorePoolOps.compiled_op25_refines_abstract"], "WEAKER",
    "as depositBuffer (op25). Only gap: DexHasVaultSpl " + I175)
add(TBSA + "compiled_resolveMarket_counter_frame", ["AbstractCoreStep.compiled_op16_refines_op"], "EQUIVALENT",
    "ResolveStep carries the cumBadDebtPaid frame (used by abstractCore21Step_badDebt)")
add(TBSA + "dust_counter_frame", ["AbstractCoreStep.compiled_op16_refines_op"], "SUBSUMED-HELPER", "resolve-internal stage frame")
add(TBSA + "resolved_routing_counter_frame", ["AbstractCoreStep.compiled_op16_refines_op"], "SUBSUMED-HELPER", "resolve-internal stage frame")
add(TBSA + "refreshLeg_counter_fields", ["AbstractCoreOp10Op11.refresh_commit_effect"], "SUBSUMED-HELPER", "memory-level part of the refresh frame")
add(TBSA + "compiled_refreshLeg_counter_frame", ["AbstractCoreOp10Op11.refresh_commit_effect"], "EQUIVALENT",
    "commitTx-level buffer and cumBadDebtPaid frame for Op10; market key existential but AbsRel covers every market")
add(TBSA + "CounterTrade.compiled_trade_counter_frame", ["AbstractCoreOp10Op11.trade_commit_effect"], "EQUIVALENT", "Op11 frame at commitTx")
add(TBSA + "CounterTrade.matcher_counter_frame", ["AbstractCoreOp23.matcher_commit_effect"], "EQUIVALENT", "every batch market keeps buffer and cumBadDebtPaid")
add(TBSA + "compiled_matcher_first_counter_frame", ["AbstractCoreOp23.matcher_commit_effect"], "EQUIVALENT", "as matcher_counter_frame")
add(TBSA + "CounterTrade.FinancialEffect.of_fields", ["TypedCoreLiveOpsDischarge.FinancialTrade.FinancialEffect.of_fields"], "SUBSUMED-HELPER",
    "FinancialEffect lost its buffer/cumBadDebtPaid conjuncts; those moved to TypedTradeWire3.QR.badDebt and the *_commit_effect theorems")
add(TBSA + "liq_prefix_state_with_mode", ["TypedLiqMode1.liq_prefix_state"], "SUBSUMED-HELPER", "liquidation prefix helper")
for h in ["CounterTrade.FinancialEffect.trans", "CounterTrade.financial_stack", "CounterTrade.core_top", "CounterTrade.netted_top",
          "CounterTrade.trade_md", "CounterTrade.md_dispatch", "CounterTrade.settleDelta"]:
    add(TBSA + h, [], "SUBSUMED-HELPER",
        "moved to TypedCoreLiveOpsDischarge.FinancialTrade.*; FinancialEffect no longer carries the bad-debt frame, which is now "
        "TypedTradeWire3.QR.badDebt (tradeDispatch_spec) and trade/matcher_commit_effect at commitTx")
for h in ["CounterLiquidation.mode0_effect", "CounterLiquidation.mode1_effect"]:
    add(TBSA + h, ["TypedLiqId.mode0_badDebt", "TypedLiqId.mode1_badDebt"], "SUBSUMED-HELPER",
        "moved to TypedCoreLiveOpsDischarge.FinancialLiquidation.*; bad-debt frame now in TypedLiqId.mode{0,1}_badDebt (memory level). "
        "Not lifted to commitTx: see " + B_ISSUE)
for h in ["compiled_order_witness", "cross_bankruptcy_sibling_lockedMm_isolated_and_order_witness"]:
    add(TBSA + h, [AB + h], "EQUIVALENT", "moved; compiledOrderProbe rewritten with tuple lets, same computation")

# ---------------- TypedTokenOwnerPin (deleted b038316) ----------------
for h in ["core_deposit_ownerPin", "core_depositInsurance_ownerPin", "core_withdrawInsurance_ownerPin", "core_depositBuffer_ownerPin",
          "core_withdrawBuffer_ownerPin", "core_withdraw_ownerPin", "core_claimReward_ownerPin", "core_liquidate_ownerPin"]:
    add(TOP + h, ["AbstractTokenOwnerPinCore.core_spl_transfer_ownerPin"], "EQUIVALENT",
        "kind-parametric theorem over the same 8 handlers and the same parsers (CoreTransferKind.accounts); only the projection of non-token accounts is dropped")
add(TOP + "initializedTokenAccount_owner", ["AbstractTokenOwnerPinReward.reward_init_ownerPin"], "SUBSUMED-HELPER", "now private initTokOwner, consumed by reward_init_ownerPin")
add(TOP + "companion_linkedCore_ownerPin", ["AbstractTokenOwnerPinCore.companion_linkedCore_ownerPin"], "EQUIVALENT",
    "identical except `CpiInvokeAuto.SignedCpiCallSpec` written unqualified")
for h in ["reward_init_targets_ownerPin", "reward_settleEpoch_ownerPin"]:
    add(TOP + h, ["AbstractTokenOwnerPinReward." + h], "EQUIVALENT", "moved; rewardInitTargets/rewardSettleTargets only rename binders")

# ---------------- TypedToken2022Chain (deleted 0babd6a, restored f47e5b2 = #180 fix) ----------------
T22 = V + "TypedToken2022Chain."
T22C = "AbstractToken2022Chain."
R180 = "restored in f47e5b2 (closes #180): "
for h in ["token2022_trace_preserves_globalInv", "token2022_step_preserves_globalInv", "token2022_core_preserves_globalInv"]:
    add(T22 + h, [T22C + h], "EQUIVALENT", R180 + "statement identical to 1fe22d9 (Token2022ScopedTrace live/core/trading/transfer/external/foreign/tick/revert; TypedToken2022GlobalInvAt ∧ Frozen)")
for h, new in [("token2022_startWindDown_preserves_globalInv", "AbstractToken2022Simple.token2022_startWindDown_preserves_globalInv"),
               ("token2022_initPortfolio_preserves_globalInv", "AbstractToken2022Simple.token2022_initPortfolio_preserves_globalInv"),
               ("token2022_setPortfolioMatcher_preserves_globalInv", "AbstractToken2022Simple.token2022_setPortfolioMatcher_preserves_globalInv"),
               ("token2022_external_preserves_globalInv", "AbstractToken2022Scope.token2022_external_preserves_globalInv"),
               ("token2022_foreign_preserves_globalInv", "AbstractToken2022Scope.token2022_foreign_preserves_globalInv"),
               ("token2022_accts_eq_preserves_globalInv", "AbstractToken2022Scope.token2022_accts_eq_preserves_globalInv"),
               ("RecordLift.lifecycle", "AbstractToken2022Lifecycle.lifecycle"), ("RecordLift.vault", "AbstractToken2022Vault.vault"),
               ("RecordLift.trade", "AbstractToken2022Trade.trade"), ("RecordLift.tradeWithMatcher", "AbstractToken2022Trade.tradeWithMatcher"),
               ("DmpLift.core", "AbstractToken2022Dmp.core"), ("LiquidationLift.core", "AbstractToken2022LiqTail.core"),
               ("RecordLift.updateOracle_default", "AbstractToken2022Simple.updateOracle_default"),
               ("RecordLift.closeAccount_default", "AbstractToken2022Lifecycle.closeAccount_default"),
               ("RecordLift.resolveMarket_default", "AbstractToken2022Lifecycle.resolveMarket_default"),
               ("RecordLift.createMarket_default", "AbstractToken2022Simple.createMarket_default"),
               ("RecordLift.initDex_token2022", "AbstractToken2022Lifecycle.initDex_token2022")]:
    add(T22 + h, [new], "EQUIVALENT", R180 + "per-op Token-2022 lift restored; feeds token2022_core_preserves_globalInv (identical statement)")
for h, new in [("RecordLift.stepFacts_core", "TypedVaultWire.stepFacts_core"), ("DmpLift.uPred_old", "TypedTradeWire1.uPred_old"),
               ("DmpLift.caseA_pre", "TypedTradeWire1.caseA_pre"), ("DmpLift.dexOut", "TypedTradeWire1.dexOut"),
               ("DmpLift.vault_kept", "TypedTradeWire1.vault_kept"), ("DmpLift.frozen_out", "TypedTradeWire1.frozen_out"),
               ("DmpLift.dmp_stepFacts", "TypedTradeWire1.dmp_stepFacts"), ("RecordLift.op23_tail", "TypedTradeWire3.op23_tail"),
               ("RecordLift.handleTradeWithMatcher_core_spec", "TypedTradeWire3.handleTradeWithMatcher_core_spec"),
               ("LiquidationLift.fee_stage", "TypedTradeWire2.fee_stage")]:
    add(T22 + h, [new], "SUBSUMED-HELPER", "Token-2022 copy of a classic-SPL helper that still exists")
for h in ["DmpLift.uPred_lam", "DmpLift.uPred_empty", "DmpLift.uPred_post", "LiquidationLift.size_le", "LiquidationLift.FeeStage.agree6"]:
    add(T22 + h, [], "SUBSUMED-HELPER", "same statement already in TypedTradeWire1/2 (classic helpers); only reachable defs moved")
add(T22 + "NonVacuity.preparation_runtime", ["AbstractToken2022Witness.preparation_runtime"], "EQUIVALENT", "moved witness")
add(T22 + "NonVacuity.test92_genesis_thaw_core_witness", ["AbstractToken2022Witness.test92_genesis_thaw_core_witness"], "EQUIVALENT",
    R180 + "witness ends again in TypedToken2022GlobalInvAt ∧ Frozen genesis cN")

# ---------------- db955f0 (#171 swap #10, TypedClear* -> AbstractClearDeadLeg*): moved ----------------
add("TypedClearDeadLegFresh.core_dispatch_clearDeadLeg_shortfall_siblings_fresh", ["AbstractClearDeadLegTx.core_dispatch_clearDeadLeg_shortfall_siblings_fresh"], "EQUIVALENT",
    "db955f0 moved; identical up to the position of the `slotIdx.toNat < 8` conjunct")
add("TypedClearDeadLegFresh.handleClearDeadLeg_shortfall_siblings_fresh", ["AbstractClearDeadLegFresh.handleClearDeadLeg_shortfall_siblings_fresh"], "EQUIVALENT",
    "db955f0 moved; identical up to the position of the `slotIdx.toNat < 8` conjunct")
add("TypedClearDeadLegFreshWitness.handleClearDeadLeg_shortfall_siblings_fresh_witness", ["AbstractClearDeadLegWitness.handleClearDeadLeg_shortfall_siblings_fresh_witness"], "EQUIVALENT",
    "db955f0 moved; Op13ShortfallSiblingsFresh definition identical apart from line wrapping")

# ---------------- d7e8bb8 (#171 swap #14, Liq leaves): moved; SlotLiqStep fields identical (binder grouping only) ----------------
add("TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_eff_slack", ["AbstractLiqSlotFeeBound.SlotLiqSeq.totalFee_le_eff_slack"], "EQUIVALENT",
    "d7e8bb8 moved; statement identical, SlotLiqStep has the same fields/types (only `(mode side : UInt8)`-style binder grouping)")
add("TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_no_gain", ["AbstractLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_no_gain"], "EQUIVALENT",
    "d7e8bb8 moved; statement identical, SlotLiqStep has the same fields/types (only `(mode side : UInt8)`-style binder grouping)")
add("TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_plus_gain", ["AbstractLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_plus_gain"], "EQUIVALENT",
    "d7e8bb8 moved; statement identical, SlotLiqStep has the same fields/types (only `(mode side : UInt8)`-style binder grouping)")
add("TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_freeCap_plus_lockedMm", ["AbstractLiqSlotFeeBound.SlotLiqSeq.totalFee_le_freeCap_plus_lockedMm"], "EQUIVALENT",
    "d7e8bb8 moved; statement identical, SlotLiqStep has the same fields/types (only `(mode side : UInt8)`-style binder grouping)")
add("TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_notional_bps", ["AbstractLiqSlotFeeBound.SlotLiqSeq.totalFee_le_notional_bps"], "EQUIVALENT",
    "d7e8bb8 moved; statement identical, SlotLiqStep has the same fields/types (only `(mode side : UInt8)`-style binder grouping)")
add("TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_raw_slack", ["AbstractLiqSlotFeeBound.SlotLiqSeq.totalFee_le_raw_slack"], "EQUIVALENT",
    "d7e8bb8 moved; statement identical, SlotLiqStep has the same fields/types (only `(mode side : UInt8)`-style binder grouping)")
add("TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_unhaircutted_uniform", ["AbstractLiqSlotFeeBound.SlotLiqSeq.totalFee_unhaircutted_uniform"], "EQUIVALENT",
    "d7e8bb8 moved; statement identical, SlotLiqStep has the same fields/types (only `(mode side : UInt8)`-style binder grouping)")

# ---------------- 957c179 (#171 tower collapse #8, TypedWinnerPayout*) ----------------
add("TypedWinnerPayoutChain.winner_open_close_realise_withdraw_exact_payout", ["AbstractWinnerPayoutGeneral.winner_open_close_realise_withdraw_exact_payout"], "EQUIVALENT",
    "restored in cc0af62 (#184): same WinnerStoryPre + signer premises; conclusion folded into WinnerPayoutGeneralPost carrying every baseline payout/SPL conjunct, plus AT links")

# ---------------- 5f24f1f (#186): certified vault re-pointed to the post-#181 ELF ----------------
for h in ["certified_percolatorVault_request_delayed_exists", "certified_percolatorVault_withdraw_delayed_exists"]:
    add("TypedCertifiedPercolatorVault." + h, ["TypedCertifiedPercolatorVault." + h], "EQUIVALENT",
        "5f24f1f (#186): only expectedElfSize/expectedSha256Hex changed, 63656/9c1b3cec -> 63920/f765733c == our --certify-strict build of the #181 vault at 957c179")

# ---------------- 9d6a1a7 (TypedInsNoDilution tower -> AbstractInsNoDilution): moved ----------------
add("TypedInsNoDilutionStep.full_step_preserves_lp_holding", ["AbstractInsNoDilutionWitness.full_step_preserves_lp_holding"], "EQUIVALENT",
    "9d6a1a7 moved; {w}{t} binders became section variables, proof now term-mode; premises and LpHolding conclusion identical")
add("TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace", ["AbstractInsNoDilutionWitness.lp_no_dilution_over_full_interleaved_trace"], "EQUIVALENT",
    "9d6a1a7 moved; {w}{t} binders became section variables; statement otherwise identical")

# ---------------- others ----------------
add("TypedCompanionStrengthened.ewmaAfterHoursBanded_exact", ["AbstractCompanionEwmaCrank.ewmaAfterHoursBanded_exact"], "EQUIVALENT",
    "moved (bbefb1e); `TypedEwmaAndOcoSpecs.ewmaAfterHoursBanded` written unqualified")
add("TypedCompanionStrengthened.limitMatcher_oco_sync_reduces_sibling", ["AbstractCompanionOco.limitMatcher_oco_sync_reduces_sibling"], "EQUIVALENT",
    "moved; ocoCommit inlines `let dec`, same program")
add("TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi", ["TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7"], "SUBSUMED-HELPER",
    "58e3afd narrowed this bridge to the witness constants (was general with a `dispatch = handleWithdrawVault` premise); it had no users at 1fe22d9; "
    "the general op-3 open-LP withdraw flow stays in TypedVaultOpenDelayedDischarge.*_of_core_op7 (SAME)")
add("TypedInsResolvedExitWitnessStepsA.stage2a_core_deposit_insurance", ["TypedInsResolvedExitWitnessDep.stage2_lpB_deposit"], "STRONGER",
    "dcd6e13: separate Core deposit + module pre-program replaced by one linked InsuranceModule->Core->SPL deposit")
add("TypedInsResolvedExitWitnessStepsA.stage2b_lpB_deposit_mod", ["TypedInsResolvedExitWitnessDep.stage2_lpB_deposit"], "STRONGER", "as stage2a")
for n, new in [("TypedInsResolvedExitWitnessStepsB.stage3a_refresh_winner", "TypedInsResolvedExitWitnessSteps3a.stage3a_refresh_winner"),
               ("TypedInsResolvedExitWitnessStepsB.stage3b_liquidate_bankrupt", "TypedInsResolvedExitWitnessSteps3b.stage3b_liquidate_bankrupt")]:
    add(n, [new], "EQUIVALENT", "moved; genesis-compatible fixture chain (dcd6e13)")
add("TypedInsResolvedExitEndToEnd.ins_resolved_delayed_exit_end_to_end", ["TypedInsResolvedExitEndToEnd.ins_resolved_delayed_exit_end_to_end"], "STRONGER",
    "dcd6e13 adds committed SPL dest/vault balance readback conjuncts; CompiledInsBufQueueStep gains a constructor (more interleavings covered)")
add("TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis", ["TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis"], "STRONGER", "as end_to_end")
add("TypedInsResolvedExitWitness.ins_resolved_delayed_exit_5stage_witness", ["TypedInsResolvedExitWitness.ins_resolved_delayed_exit_5stage_witness"], "STRONGER",
    "witness: InsShareLedgerInv + frozen rules + linked deposit + SPL readback + exact payout equality")
add("TypedInsResolvedExitWitnessWd.stage5_resolved_withdraw", ["TypedInsResolvedExitWitnessWd.stage5_resolved_withdraw"], "STRONGER", "adds SPL readback conjuncts")
for n in ["TypedInsDelayedExitMath.compiled_ins_buf_queue_summary", "TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end",
          "TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end", "TypedInsDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users"]:
    add(n, [n], "STRONGER", "dbeb8a9 adds CompiledInsBufQueueStep.bufLiquidityLinked: the other-users trace may now also contain linked buffer-LP withdrawals")
for n in ["TypedBufferNavAndBounty.bounty_unconditional_witness", "TypedResolveFrontedDebt.dispatch_resolveMarket_fronted_le_uncovered_debt",
          "TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory", "TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory",
          "TypedPnlSolvent.typed_bounty_not_claimable_maxFront5000", "TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_from_insTrace",
          "TypedPnlSolvent.typed_chain_bounty_not_claimable_maxFront5000", "TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_unconditional",
          "TypedResolveWinnerHaircut.resolveMarket_winner_haircut_le_uncovered_debt", "TypedResolveWinnerHaircut.dispatch_resolveMarket_winner_haircut_le_uncovered_debt",
          "TypedResolveWinnerWitness.concrete_zero_debt_full_payout_witness", "TypedResolveWinnerWitness.concrete_nonzero_debt_haircut_witness"]:
    add(n, [n], "EQUIVALENT", "only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa)")
for n in ["TypedVaultLpHistory.vault_lp_history_rule_bounded_ni", "TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni",
          "TypedVaultLpNonVacuity.witness_history_cancel_headline", "TypedVaultLpNonVacuity.witness_history_deposit_headline",
          "TypedVaultLpNonVacuity.witness_history_positive_withdraw_headline", "TypedVaultLpRequestWitness.witness_history_requestWithdraw_headline",
          "TypedVaultLpCompiledWitness.witness_vaultSetMatcherCpi_headline"]:
    add(n, [n], "EQUIVALENT", "58e3afd adds `byteArrayRead pvIx 0 = 3` to VaultLpStep.vaultWithdrawCpi; PercolatorVault.dispatch reaches "
        "pvWithdrawPreCpi only for op 3 (PercolatorVault.lean:1785), so no executable history is excluded")
add("TypedWithdrawOpenMultiLeg.op7_withdraw_two_leg_live_witness", ["TypedWithdrawOpenMultiLeg.op7_withdraw_two_leg_live_witness"], "EQUIVALENT",
    "fixture accounts rebuilt with WitnessAuto.mkAcct (compression); statement text identical")
add("TypedTradeWire3.tradeDispatch_spec", ["TypedTradeWire3.tradeDispatch_spec"], "STRONGER", "TradeStep's QR result gains the badDebt frame (b1cd24e)")

# ---------------- 481bf2e (#171 swaps #7 + #11): moved, statements identical ----------------
add("TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced", ["AbstractInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced"], "EQUIVALENT",
    "481bf2e moved to AbstractInsWithdrawMinPayout; binders now section variables; hypotheses and PaidAtLeast conclusion identical")
add("TypedInsWithdrawMinPayout.handleWithdrawK_rejects_below_minPayout", ["AbstractInsWithdrawMinPayout.handleWithdrawK_rejects_below_minPayout"], "EQUIVALENT",
    "481bf2e moved; WithdrawPreconditions/below premises and the minPayoutNotMet + frame conclusion identical")
add("TypedInsWithdrawMinPayout.handleWithdrawK_legacy9_minPayout_zero", ["AbstractInsWithdrawMinPayout.handleWithdrawK_legacy9_minPayout_zero"], "EQUIVALENT",
    "481bf2e moved; RHS is legacyWithdrawK unfolded (same do-block), premises identical")
add("TypedCensorshipBounds.compiled_handleUpdateOracle_effMaxMove_matches", ["AbstractCensorshipBounds.compiled_handleUpdateOracle_effMaxMove_matches"], "EQUIVALENT",
    "481bf2e moved; the non-empty-market disjunction is folded into abbrev NonEmptyMkt, otherwise identical")
add("TypedMultiDexUnscopedExit.multiDex_core_flat_withdraw_from_genesis", ["AbstractMultiDexIsolation.multiDex_core_flat_withdraw_from_genesis"], "EQUIVALENT",
    "481bf2e moved; per-account tx premises became section variables and the conclusion is folded into FlatWithdrawPost (same frozen/rulesFrozen/withdraw post)")

# ---------------- 9cb1abc (#171 Swap #9): TypedWinnerFronted* tower -> AbstractWinnerFronted* ----------------
WF = ("9cb1abc: the old explicit Op 23 hypotheses (bundle b, nonDup, distinct keys, ChainDataBounded, account lookups, owners/sizes, "
      "matcherFront/sysInvokeSignedC/CPI frame, matcher return block, SettledMatcherTailReady, mode = 1, quote bounds, SettledMultiHyps, "
      "Dex/Portfolio meta) are moved verbatim into the structure Op23ClosePre (AbstractWinnerFrontedDirectChain.lean); "
      "WinnerFrontedTrace's inline op23CalleeLinked field is factored into def Op23CalleeLinkedStep with identical body "
      "(callee-linked Core.dispatch + OracleAmmMatcher.entrypoint on the marshaled CPI state + commitTx); Op 10 / Op 7 CompiledTxStep fields unchanged; "
      "conclusion identical up to H -> P.H, tail -> P.tail")
add("TypedWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain", ["AbstractWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain"],
    "EQUIVALENT", WF + ". Old hSide : takerIsLong = 1 is now Op23ClosePre.hSide (1 ∨ 0) plus hLong : takerIsLong = 1; "
    "with takerIsLong = 1 and mode 1, offerLongPfl/offerShortPfl reduce to (takerData, lpData) and hH0Meta to H.HL — the old premises; "
    "payout = capital + realized posPnl and exact SPL credit unchanged")
add("TypedWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain", ["AbstractWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain"],
    "EQUIVALENT", WF + ". Baseline bd627d7 already had hSide : takerIsLong = 1 (#172); the new statement specializes "
    "`if side = 1 then slotL else slotS` / postTradeTakerHdr/Leg side to slotL / postTradeHdrL/LegL, definitionally equal under that premise; "
    "∀ partial w within the remaining-legs IM gate, exact SPL credit w and sibling-leg preservation unchanged")
add("TypedWinnerFrontedMultiLegDirectChain.winner_fronted_multiLeg_op23_op7_direct_chain", ["AbstractWinnerFrontedDirectChain.winner_fronted_multiLeg_op23_op7_direct_chain"],
    "EQUIVALENT", WF + ". Both sides kept (takerIsLong = 1 ∨ 0, slotT by side). Only addition: Op23ClosePre.hM0Meta "
    "(market magic, dex = K.dexKey, status = ACTIVE), absent at bd627d7; implied in every non-vacuous use because in-trade realization "
    "only happens on an ACTIVE market (Core/Kernels.lean:660 defers to Resolve/Claim otherwise) and Core validates the market's magic and dex")
for old, new in [("TypedWinnerFrontedWitness.winner_fronted_op23_op10_op7_concrete_witness", "AbstractWinnerFrontedWitness.winner_fronted_op23_op10_op7_concrete_witness"),
                 ("TypedWinnerFrontedMultiLegWitness.winner_fronted_multiLeg_long_partial_withdraw_witness", "AbstractWinnerFrontedMultiLegWitness.winner_fronted_multiLeg_long_partial_withdraw_witness"),
                 ("TypedWinnerFrontedMultiLegShortWitness.winner_fronted_multiLeg_short_partial_withdraw_witness", "AbstractWinnerFrontedShortWitness.winner_fronted_multiLeg_short_partial_withdraw_witness")]:
    add(old, [new], "EQUIVALENT",
        "moved; statement text identical (same concrete amounts). Reachable-definition changes: trace structures now use Op23CalleeLinkedStep "
        "(identical body), fixture byte builders consolidated (fAmmCtxPieces/fLegPieces/fLpPieces/m* -> mkAmmCtxPieces etc.)")

# ---------------- e3c58de (#171 Swap #12): TypedGenesisNonFlatExits -> AbstractGenesisNonFlatExits ----------------
GEN = ("e3c58de: the genesis premises (w, CleanGenesis, InitDexStep, AgaveTrace, VaultScopedTrace) moved to section `variable`s with "
       "`include genesis step scope` (AbstractGenesisNonFlatExits.lean:43-47), so they are still binders of the theorem; the extractor does not "
       "see section variables, hence the statement diff")
add("TypedGenesisNonFlatExits.op7_withdraw_open_multiLeg_from_genesis", ["AbstractGenesisNonFlatExits.op7_withdraw_open_multiLeg_from_genesis"],
    "EQUIVALENT", GEN + "; remaining text differs only by Market/PortfolioHeader/Dex.readBytes x.data -> mktOf/pflOf/dexOf x and `let ms := withdrawMultiMetas …`; "
    "compiled Core.dispatch/handleWithdrawCollateral run, ProgramAgaveStep, frame and exact capital/vault/SPL deltas unchanged")
add("TypedGenesisNonFlatExits.ins_delayed_request_and_withdraw_from_genesis", ["AbstractGenesisNonFlatExits.ins_delayed_request_and_withdraw_from_genesis"],
    "EQUIVALENT", GEN + "; the handleWithdraw run, totalShares/receipt-share decrements and the `0 < wdPayNat → ∃ payout` SPL dest/vault/poolCash "
    "conjunct are folded into abbrev InsWdPost (AbstractGenesisNonFlatExits.lean:30) verbatim (conjunct order changed only)")

# ---------------- section-context fingerprints (ctx_fp, added 2026-12-15) ----------------
# Rows whose statement was SAME but whose in-scope section context differs from baseline.
for h in ["owned_valid", "owned_quad", "qf_cond", "op23_setup'"]:
    add(TBSA + "CounterTrade." + h, ["TypedCoreLiveOpsDischarge.FinancialTrade." + h], "SUBSUMED-HELPER",
        "moved helper; statement identical; section context gains only the implicit `variable {Q : Quad} {b : Bool}` (no hypothesis)")

add(V + "TypedToken2022Chain.RecordLift.core_checkSysProg_ok", ["TypedSimpleWire.core_checkSysProg_ok"], "EQUIVALENT",
    "moved; statement identical; the only reachable-definition delta is binder names (`metas`, `mintKey`, `payerKey`) in the old "
    "file's section `variable` lines that resolved to same-named defs — a ctx-token false positive, no premise involved")

# ---------------- e335b7d re-review (#175 / #177 / #182 integration) ----------------
I175R = ("#183 (open; residual of #175, closed by e335b7d for the single-DEX part only): DexHasVaultSpl / TradeDexHasVaultSpl / hVaultSpl still require "
         "EVERY progId DEX to have a classic-SPL vault, so one permissionless Token-2022 InitDex still falsifies them; the 1fe22d9 premise "
         "(w.Inv c) constrained only w.dexKey")
I182R = ("#182 residual (closed by e335b7d for the per-tx leg pin only): AbstractBufferShortfallProv.StepShortfallProvenance still gives, for "
         "Op12-mode0/Op13 events, `sf = 0 ∨ ∃ kP p legIdx, w.portfolios kP = some p ∧ (p.legs legIdx).marketId = m.marketId ∧ SettlementExact …` — "
         "ANY portfolio of the pre-world (not this step's victim) and a `sf = 0` escape")
LEGFIX = "e335b7d pins the leg: `(pV.legs legIdx).marketId = m.marketId` (per-tx #182 item fixed) and adds the per-portfolio credit-delta conjunct"
add(TBSA + "CounterLiquidation.compiled_liquidation_charge_effect", [LIQ], "WEAKER", LEGFIX + ". Remaining gap: hVaultSpl — " + I175R)
add(TBSA + "compiled_clearDeadLeg_charge_effect", [CDL], "EQUIVALENT",
    LEGFIX + " (Op13 has no vault premise). Per-tx SettlementExact on the victim's leg for this market at commitTx = the 1fe22d9 "
    "TransactionSettlementOrigin content, modulo findLegLoop's 'first active leg' (one leg per marketId is a program invariant)")
add(TBSA + "clearDeadLeg_charge_effect", [CDL], "EQUIVALENT", "pre-commit form; as compiled_clearDeadLeg_charge_effect")
add(TBSA + "transaction_settlement_origin", [LIQ, CDL], "WEAKER",
    LEGFIX + ". Op13 side EQUIVALENT; Op12 side still carries hVaultSpl — " + I175R)
for h in ["CompiledBufferStep.extract", "CompiledBufferStep.event_spec", "CompiledBufferTrace.provenance"]:
    add(TBSA + h, [REC, PROV], "WEAKER", "1-to-1 step-indexed events restored (1eb37a8). Remaining gaps: " + I182R + "; trace steps op6-9/24/25/12 carry " + I175R)
add(TBSA + "buffer_shortfall_trace_conservation", [TRC, REC], "WEAKER",
    "MIXED: 21-op coverage and conservation over the recorded log; provenance per step via StepRecordsEvent. Remaining gaps: " + I182R + "; " + I175R)
add(TBSA + "compiled_takeover_counter_frame", ["AbstractBufferShortfall.compiled_takeover_counter_frame"], "WEAKER",
    "statement unchanged by e335b7d; only gap: hV : TradeDexHasVaultSpl — " + I175R)
add(TBSA + "nonbankrupt_ops_never_charge_buffer", [NB, "AbstractCoreOp10Op11.refresh_commit_effect",
     "AbstractCoreOp10Op11.trade_commit_effect", "AbstractCoreOp23.matcher_commit_effect",
     "AbstractBufferShortfall.compiled_takeover_counter_frame"], "WEAKER",
    "refresh/trade/op23 EQUIVALENT (e335b7d adds distinct-counterparty and pairwise credit-sum conjuncts); mode-1 branch needs TradeDexHasVaultSpl — " + I175R)
add(TBSA + "compiled_depositBuffer_counter_frame", [NB, "AbstractCorePoolOps.compiled_op24_refines_abstract"], "WEAKER", "only gap: DexHasVaultSpl — " + I175R)
add(TBSA + "compiled_withdrawBuffer_counter_frame", [NB, "AbstractCorePoolOps.compiled_op25_refines_abstract"], "WEAKER", "only gap: DexHasVaultSpl — " + I175R)

# ---------------- 925b9f7 (#171 Swap #19): pool delayed-exit genesis + Op23 close-short leaves ----------------
POOLG = ("925b9f7: all explicit hypotheses of the 1fe22d9/dbeb8a9 statement are the conjuncts of abbrev PoolGenesisHyps (AbstractPoolDelayedExitGenesis.lean) "
         "— bounds, ReqHyps, reqLive, peekPoolKind = kind, parse/len/op 4, metas keys, commit of the request, CompiledInsBufQueueTrace, a.nav.Good, "
         "W-side keys/nonDup/maturity/burn ≤ req/op 2, AcctViewSync dex/mkt/vault, mkt.dex, WdGuards, cash read at poolCashOff kind "
         "(= MktOff.insurance for 0, MktOff.buffer for 1, InsuranceModule.lean:239), DelayedReady→CorePoolBacking→EndToEndPoolHyps, pool-kind byte; "
         "genesis/step/scope are section variables with `include genesis step scope`; the conclusion is PoolGenesisPost (request dispatch + commit, receipt "
         "unchanged + ProtectedInsReceipt, withdraw dispatch, share decrements) with the kind-specific bound and the SPL dest/vault/cash tail "
         "(PoolGenesisSplTail) passed in — identical conjuncts")
add("TypedInsDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users", ["AbstractPoolDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users"],
    "EQUIVALENT", POOLG + "; actA/actB (non-RESOLVED) stay explicit")
add("TypedBufDelayedExitGenesis.buf_delayed_exit_from_genesis_other_users", ["AbstractPoolDelayedExitGenesis.buf_delayed_exit_from_genesis_other_users"],
    "EQUIVALENT", POOLG + " (kind 1, baseline dbeb8a9)")
add("TypedOp23CloseShortCor.dispatch_oracleAmm_close_short_mode4_exists", ["AbstractOp23CloseShortCor.dispatch_oracleAmm_close_short_mode4_exists"],
    "EQUIVALENT", "925b9f7: the 1fe22d9 hypotheses (entryMem … opcode, incl. the #140 `link` premise) are the conjuncts of abbrev CloseShortHyps; "
    "mCore/market/freshCtx became implicit; conclusion CloseShortPost has the same compiled quote / sysInvokeSignedC / handleTradeWithMatcher / "
    "Core.dispatch / Core.entrypoint / reducedMktAdl / leg conjuncts, with `dispatchOfferCore … 4 1` which unfolds (offerTakerBuys 4 1 = true) to the "
    "old `tradeNettedCore f.dData mCore f.takerData f.lpData`")

# ---------------- notation-aware section context (2026-12-15) ----------------
add("TypedReduceOnlyForward.trader_reducing_close_forward_core_and_matcher", ["TypedReduceOnlyForward.trader_reducing_close_forward_core_and_matcher"],
    "EQUIVALENT", "statement and section context unchanged; the only reachable-definition delta is the deleted pure-model defs "
    "PureTradeCore.St / PureTradeCore.kc (reached through a dependency file's notation at baseline) — no compiled def changed")

# ---------------- 5ce991c (#171 Swap #16) and 8b3a97b (#171 Swap #18) ----------------
INS = ("5ce991c: moved to AbstractInsSlippageAndNoSat; `InsuranceModule.`/`AccountView.`/`MathSpecs.` qualifiers dropped (opened), "
       "section context gains `set_option autoImplicit false` only; same compiled handler premise and conclusion")
for h in ["compiled_cancelWithdraw_resets_start_slot", "compiled_deposit_min_shares_floor", "compiled_requestWithdraw_locks_timer",
          "ins_deposit_min_shares_bound"]:
    add("TypedInsSlippageAndNoSat." + h, ["AbstractInsSlippageAndNoSat." + h], "EQUIVALENT", INS)
add("TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis", ["AbstractInsAndVaultDelayedExit.ins_resolved_delayed_exit_from_genesis"],
    "STRONGER", "5ce991c: moved; text differs only by `local notation` abbreviations rTx/wTx/sTx/wAcc/wSp/insM/frM "
    "(AbstractInsAndVaultDelayedExit.lean:120-126, = serializeTxWithCpi / serializeLinkedInsTx / serializeTx / accPtr ACC_MEM_LO / txAccSpecs / "
    "acctMktInsurance / acctMktInsFronted) and `by omega` index proofs; keeps the dcd6e13 SPL dest/vault readback conjuncts (STRONGER than 1fe22d9)")
add("TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch", ["AbstractInsAndVaultDelayedExit.vault_withdraw_delayed_flat_dispatch"],
    "EQUIVALENT", "5ce991c: the WithdrawPostFull / payoutOfFull cap / full-burn receipt-reset conjuncts are folded verbatim into abbrev DelayedFlatPost "
    "(AbstractInsAndVaultDelayedExit.lean:81); premises unchanged")
for h in ["witness_history_cancel_headline", "witness_history_deposit_headline", "witness_history_positive_withdraw_headline"]:
    add("TypedVaultLpNonVacuity." + h, ["AbstractVaultWitnessPack." + h], "EQUIVALENT",
        "8b3a97b: moved; `cfg` is `private abbrev cfg := sampleVaultLpConfig`; the NAV/live/receipt conjuncts are folded verbatim into abbrev LpNiTail "
        "(AbstractVaultWitnessPack.lean:46); same concrete 400000 / 50000 values")
for h, pool, cap in [("concrete_zero_debt_full_payout_witness", 20, 120), ("concrete_nonzero_debt_haircut_witness", 15, 115)]:
    add("TypedResolveWinnerWitness." + h, ["AbstractResolveAndRewardWitnesses." + h], "EQUIVALENT",
        f"5ce991c: moved; conclusion is private abbrev WinnerWitnessPost {pool} {cap} … whose body is the old conjunction verbatim "
        "(MarketDebtHistory, compiled Op16 dispatch → resolvedNum/Den, Op17 dispatch → capital) with Market/PortfolioHeader.readBytes as mRd/pRd")
add("TypedLiqMode1Dispatch.core_dispatch_liquidate_mode1_exact", ["AbstractTradeLiqDispatch.core_dispatch_liquidate_mode1_exact"],
    "EQUIVALENT", "8b3a97b: moved; `LiquidateBaseAccs.unpack … = .ok (…) s` written as abbrev LiqUnpackOk, AccountView. qualifiers dropped; "
    "same compiled Core.dispatch / settle / fee / keeper-takeover chain")
add("TypedLiqMode1Dispatch.handleLiquidate_mode1_exact_nonvacuous", ["AbstractTradeLiqDispatch.handleLiquidate_mode1_exact_nonvacuous"],
    "EQUIVALENT", "8b3a97b: moved; the checkDMP / Market.require_dex / PortfolioHeader.require_dex antecedents are abbrev LiqDmpPre "
    "(same three implications), unpack is LiqUnpackOk; conjuncts otherwise identical")
add("TypedOp23CloseLongCor.dispatch_oracleAmm_close_long_mode1_adl_exists", ["AbstractTradeLiqDispatch.dispatch_oracleAmm_close_long_mode1_adl_exists"],
    "EQUIVALENT", "8b3a97b: the 1fe22d9 hypotheses (front … opcode, incl. the #140 link premise) are the fields of structure CloseLongCtx "
    "(mode 1, dir 1); conclusion CloseLongPost with `dispatchOfferCore … 1 1`, which unfolds (offerTakerBuys 1 1 = false) to the old "
    "`tradeCore f.dData mCore f.takerData f.lpData`")

# ---------------- df0a665 re-review (#182 victim-pinned provenance, #183 per-DEX vault premise) ----------------
F182 = ("df0a665 (#182): Core21OpKind.liquidateMode0/clearDeadLeg carry (targetMkt, vicKey); the compiled op12/op13 tagged steps set them to "
        "(metaKeyOrZero metas 1, metaKeyOrZero metas 2) — the instruction's own market and portfolio accounts (LiquidateBaseAccs / DMP order "
        "dex, mkt, victim/pfl); StepShortfallProvenance mktKey → BankruptTargetProvenance: on kM = mktKey `ChargeEffect m m' sf ∧ ∃ p legIdx, "
        "w.portfolios kP = some p ∧ (p.legs legIdx).marketId = m.marketId ∧ SettlementExact m p.hdr (p.legs legIdx) sf`, otherwise `sf = 0 ∧ m' = m` "
        "(no free portfolio, no sf = 0 escape); StepRecordsEvent binds w/w' by AbsRel to the step's actual pre/post AccountDb")
F183 = ("df0a665 (#183): the vault premise is SingleDexHasVaultSpl progId c (metaKeyOrZero metas 0) / `∀ d, w.dex (metaKeyOrZero metas 0) = some d → …` "
        "— only the instruction's own Dex account must have a classic-SPL vault (same scope as 1fe22d9's w.Inv c on w.dexKey); a foreign Token-2022 "
        "DEX no longer matters (AbstractBufferShortfallCoexist.classic_spl_coexists_with_token2022_dex)")
add(TBSA + "CounterLiquidation.compiled_liquidation_charge_effect", [LIQ], "EQUIVALENT",
    F183 + "; liq_commit_effect also now states mktKey = metas[1], vicKey = metas[2], leg marketId pin (e335b7d) and mode-1 sf = 0")
add(TBSA + "compiled_clearDeadLeg_charge_effect", [CDL], "EQUIVALENT", "clearDeadLeg_commit_effect now also states mktKey = metas[1], pflKey = metas[2]; leg pinned (e335b7d)")
add(TBSA + "clearDeadLeg_charge_effect", [CDL], "EQUIVALENT", "pre-commit form; as compiled_clearDeadLeg_charge_effect")
add(TBSA + "transaction_settlement_origin", [LIQ, CDL], "EQUIVALENT", "origin = SettlementExact on the tx's own victim (metas[2]) leg for this market; " + F183)
for h in ["CompiledBufferStep.extract", "CompiledBufferStep.event_spec", "CompiledBufferTrace.provenance"]:
    add(TBSA + h, [REC, PROV], "EQUIVALENT", F182 + "; trace steps carry " + F183)
add(TBSA + "buffer_shortfall_trace_conservation", [TRC, REC], "EQUIVALENT",
    F182 + ". Nit: the exported per-event conjunct `∃ w w' m m' sf, … ∧ BankruptTargetProvenance …` omits `AbsRel c w`; the chain-bound version "
    "is in the trace hypothesis (StepRecordsEvent) and follows by induction on hTr")
add(TBSA + "compiled_takeover_counter_frame", ["AbstractBufferShortfall.compiled_takeover_counter_frame"], "EQUIVALENT", F183)
add(TBSA + "nonbankrupt_ops_never_charge_buffer", [NB, "AbstractCoreOp10Op11.refresh_commit_effect",
     "AbstractCoreOp10Op11.trade_commit_effect", "AbstractCoreOp23.matcher_commit_effect",
     "AbstractBufferShortfall.compiled_takeover_counter_frame"], "EQUIVALENT", "all branches; mode-1 branch via takeover frame — " + F183)
add(TBSA + "compiled_depositBuffer_counter_frame", [NB, "AbstractCorePoolOps.compiled_op24_refines_abstract"], "EQUIVALENT", F183)
add(TBSA + "compiled_withdrawBuffer_counter_frame", [NB, "AbstractCorePoolOps.compiled_op25_refines_abstract"], "EQUIVALENT", F183)

# ---------------- 12262dc: PROGRAM SOURCE change (PercolatorVault.handleCancelVaultAmmExit, #181) ----------------
SRC181 = ("EQUIVALENT-with-source-change (12262dc, #181): statement and section context unchanged; the only reachable definition that changed is "
          "PercolatorVault.handleCancelVaultAmmExit (Op 8), which now additionally requires, when totalPendingShares > 0, ammCtx dataLen = AmmOff.size, "
          "magic = MAGIC_MRET and (exitUnlockSlot = 0 ∨ curSlot < exitUnlockSlot). The new revert path can only make Op 8 fail more often; this row's "
          "conclusion does not require Op 8 to succeed (exit/withdraw/deposit/request/cancel-withdraw paths are other opcodes; history/NI/trace theorems "
          "quantify over steps that occurred). NOTE: mainnet round-13 vault bytes still contain the OLD Op 8")
SRC181_ROWS = ['TypedCertifiedPercolatorVault.certified_percolatorVault_request_delayed_exists', 'TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists', 'TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout', 'TypedVaultQueueStory.compiled_lp_a_exit_liveness', 'TypedVaultQueueNiTrace.compiled_vault_queue_ni', 'TypedVaultWithdrawSpotSafety.dispatch_diverged_active_leg_rejects', 'TypedVaultDepositNoDilution.dispatch_spot_no_dilution', 'TypedVaultDepositNavPost.dispatch_spot_no_dilution_final_nav', 'TypedCertifiedPercolatorVault.entry_ok_iff', 'TypedSameSlotPool.fresh_slot_net', 'TypedSameSlotPool.fresh_slot_payout', 'TypedVaultAuditSpecs.op8_full_preconditions_and_symmetric_ungriefability', 'TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness', 'TypedVaultDepositWitnessFinal.open_vault_deposit_dispatch_no_dilution_witness', 'TypedVaultWithdrawSpotSafety.resolved_zero_feed_withdrawal_witness', 'TypedVaultCancelExists.vault_cancel_dispatch_exists', 'TypedCancelRequeue.vault_cancel_request_exists', 'TypedCancelRequeue.vault_cancel_requeue_cap_growth', 'TypedShareLedgerVaultTrace.vault_compiled_trace_bootstrapped_dead_immutable', 'TypedShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger', 'TypedVaultOpenTrailGeneral.vault_delayed_request_and_dispatch_general', 'TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7', 'TypedShareLedgerVault.vault_dispatch_cancel_run', 'TypedVaultLpHistory.vault_lp_history_rule_bounded_ni', 'TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni', 'TypedEntrypointDispatch.vault_request_delayed_exists', 'TypedVaultWithdrawSpotSafety.vault_stalled_oracle_winddown_exit_exists', 'TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general', 'TypedEntrypointDispatch.vault_withdraw_delayed_exists', 'TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7', 'TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end', 'TypedVaultCpiDischarge.vault_withdraw_end_to_end_witness', 'TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7', 'TypedVaultLpRequestWitness.witness_history_requestWithdraw_headline', 'TypedVaultLpCompiledWitness.witness_vaultSetMatcherCpi_headline']
for n in SRC181_ROWS:
    extra = (". Op 8 itself: the theorem is success → necessary preconditions (implication from `h : handleCancelVaultAmmExit … = .ok`), "
             "so the extra guard keeps it true; the new guard is proven separately in AbstractVaultCancelUnlockedGuard" if "op8_" in n else "")
    prior = [r for r in R if r[0] == V + n]
    if prior:  # keep the earlier review (its replacement names and verdict); append the source-change note
        o, news, verdict, reason = prior[-1]
        add(n, news, verdict, reason + " || " + SRC181 + extra)
    else:
        add(n, [n], "EQUIVALENT", SRC181 + extra)

# ---------------- 16bd95e (#171 Tower Collapse #10): TypedGov* trace theorems deleted ----------------
GOV = ("16bd95e deleted TypedGovSafetyTrace / TypedGovPropAuthTrace and their step files; CompiledGovTrace / GovGenesis / PropFinalizeWitness "
       "still exist (AbstractGovToIncDefs.lean) but the only theorem over CompiledGovTrace at 16bd95e is the concrete fixture "
       "AbstractGovToIncApplyWitness.gov_finalize_to_incentives_apply_witness; draft issue in proof-ledger/REVIEW-16bd95e.md")
add("TypedGovSafetyTrace.compiled_gov_trace_escrow_solvency", ["TypedGovernanceSpecs.gov_escrow_solvency_trace"], "LOST",
    "compiled: every GovernanceModule.dispatch trace from GovGenesis keeps Σ liveEscrowAmt ≤ vault SPL amount. Remaining: only the Nat model "
    "gov_escrow_solvency_trace over EscrowTrace (no compiled projection). " + GOV)
add("TypedGovSafetyTrace.compiled_gov_trace_projects_to_escrowTrace", [], "LOST",
    "compiled trace → GovRealmLive ∧ EscrowTrace (vault SPL amount) (pubkeyLedger): the bridge that made the model solvency theorem a compiled fact; no counterpart. " + GOV)
add("TypedGovPropAuthTrace.compiled_gov_trace_proposal_passed_authorized", [], "LOST",
    "compiled trace: a live non-veto proposal with passed = 1 has a PropFinalizeWitness (real finalize with the strict-majority checks); only the "
    "single-tx gov_dispatch_finalizeProposal_exists and a concrete witness remain. " + GOV)
add("TypedGovPropAuthTrace.compiled_gov_trace_veto_is_terminal", [], "LOST",
    "compiled trace: a vetoed proposal (passed = 2) stays live, vetoed and payload-frozen along any later compiled trace; no counterpart "
    "(incentives_applyGov_rejects_vetoed is the incentives-side single step). " + GOV)
add("TypedGovSafetyTrace.compiled_gov_dispatch_owner_only_decrease_or_close", ["TypedGovDispatchStep.gov_dispatch_non_owner_preserves_escrow_data"], "WEAKER",
    "single compiled step survives (unchanged since 1fe22d9, fewer premises: no GovRealmLive / PDA-signer / seed-uniqueness): without the owner's "
    "signature the escrow data and unlock slot are unchanged; dropped conjunct `liveEscrowAmt cfg c' escrowKey = liveEscrowAmt cfg c escrowKey` "
    "(also depends on the account owner field, which the survivor does not state). " + GOV)

# ---------------- 4db87ec (#169 "12/12 discharge", lean-svm 343d639 -> 24dcb46) and d272de1 ----------------
CERT = ("4db87ec: `(art : StrictElfArtifact env ``<entry> opts sz hex)` → `(art : CheckedArtifact sz hex)` and `CursorScratchRuntimeObligations` → "
        "`CheckedCursorRuntimeObligations`; everything else in the statement is identical after that substitution. CheckedArtifact drops the "
        "`compileEntrypointCertifiedStrict env entry opts = .ok result` equation and stores the validator acceptances (lower/opt/machine/image, insnsEq) "
        "plus the same sha256/size/digest binding; CheckedArtifact.ofStrict maps every StrictElfArtifact to one with the same `result`, and "
        "CheckedCursorRuntimeObligations has the same 9 fields (ofStrict transports them), and CheckedOutcomeCore / CheckedElfWitness / CheckedElfExec / "
        "CheckedChainCommitOutcome bodies equal the Certified* ones — so each new theorem implies the old one. The Lean-program↔ELF link is "
        "obs.sourceCorr in both. No obligation is dropped or newly assumed in these statements")
CERT_ROWS = ['TypedCertifiedCore.certified_core_chain_step_preserves_globalInv', 'TypedCertifiedCore.certified_core_refines_dispatch_err', 'TypedCertifiedCore.certified_core_refines_dispatch_ok', 'TypedCertifiedEwmaOracle.certified_ewmaOracle_crank_sound', 'TypedCertifiedEwmaOracle.certified_ewmaOracle_init_pins_authorities', 'TypedCertifiedGovernanceModule.certified_governanceModule_unlock_liveness', 'TypedCertifiedIncentivesModule.certified_incentivesModule_reachable_claim_liveness', 'TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists', 'TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists', 'TypedCertifiedLimitMatcher.certified_limitMatcher_cancel_clears_slot', 'TypedCertifiedMatcher.certified_matcher_config_requires_authority', 'TypedCertifiedMatcher.certified_matcher_quote_bounds', 'TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound', 'TypedCertifiedOracleAdapter.certified_oracleAdapter_init_sound', 'TypedCertifiedOracleAmmMatcher.certified_oracleAmm_config_requires_authority', 'TypedCertifiedOracleAmmMatcher.certified_oracleAmm_quote_sound', 'TypedCertifiedPercolatorVault.certified_percolatorVault_request_delayed_exists', 'TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists', 'TypedCertifiedRewardModule.certified_rewardModule_claim_payment_exists']
for n in CERT_ROWS:
    add(n, [n], "STRONGER", CERT)
add("TypedGeneralLiveness.op7_withdraw_open_leg_stale_oracle", ["TypedGeneralLiveness.op7_withdraw_open_leg_stale_oracle"], "EQUIVALENT",
    "4db87ec adds `(hMintNeV : accKey s mint ≠ accKey s vaultPda)`: required by lean-svm 24dcb46's Agave-faithful CPI account resolution by "
    "pubkey (3f2105e); always true in a real withdrawal (the mint (82 B) and the vault token account (165 B) are distinct accounts, and Core checks both)")
for h, f in [("core_and_companion_spl_transfer_ownerPin", "Core"), ("percolatorVault_insurance_reward_transfer_ownerPin", "Core"),
             ("reward_settleEpoch_burn_ownerPin", "Reward")]:
    add("TypedTokenOwnerPin." + h, ["AbstractTokenOwnerPin%s.%s" % (f, h)], "EQUIVALENT",
        "invocation-level helper; 4db87ec adds `resolved : isSplTokenV1Inv mem inv → ∃ auth', resolveDefaultCpiInfos mem inv = some [...]` "
        "(burn: replaces the old `inv.infos = [...]` premise) for lean-svm 24dcb46's Agave translate_accounts model; the handler-level owner pins "
        "(core_spl_transfer_ownerPin, reward_* ownerPin) are unchanged")
for h in ["verifiedRewardDbTrace_claimQuote_liveness", "verifiedRewardDbTrace_preserves_inv", "verifiedRewardDbTrace_settleEpoch_liveness_wsol_sink"]:
    add("TypedRewardAccountDbOpPres." + h, ["TypedRewardAccountDbOpPres." + h], "EQUIVALENT",
        "statement unchanged; hypothesis bundle SinkCpiInput gains `resolved : resolveDefaultCpiInfos mem inv = some [src, mint, dst, auth]` — the "
        "lean-svm 24dcb46 Agave account-resolution model for the WSOL sink CPI; holds for the program's own sink CPI with those accounts present")
for h in ["witness_flip_q6_accepts_bothIm", "witness_flip_q7_rejects_im"]:
    add("TypedMode4FlipWitness." + h, ["TypedMode4FlipWitness." + h], "EQUIVALENT",
        "d272de1: statement identical; fixture memory flipMem moved to AbstractMode4BothImModes and rewritten with a `tbl` word table (same words)")

# ---------------- cefa6ac (#171 collapse of the AbstractVaultQueueLiveWitness cone) ----------------
for h in ["compiled_lp_a_end_to_end_queued_payout", "compiled_lp_a_exit_liveness"]:
    prior = [r for r in R if r[0] == V + "TypedVaultQueueStory." + h]
    pr = (" || prior: " + prior[-1][3]) if prior else ""
    add("TypedVaultQueueStory." + h, ["AbstractVaultQueueLiveStory." + h], "EQUIVALENT",
        "cefa6ac: moved to AbstractVaultQueueLiveStory; every `serializeTxWithLinkedCpi c2 wdMetas wdSg wdIx cfg.vaultProgId "
        "(calleeLinkedProgramCpiHandler cfg.w.progId Core.dispatch defaultCpiHandler) wdLinked` is written via `local macro \"wdS₂\"` "
        "(set_option hygiene false; identical body, binds the theorem's own c2/wdMetas/…); after expansion the statement is identical — the "
        "HdrN / NavHyp / FreshHypN / B1HypFull / WithdrawSafety / PayHypsTrail / StableCoreOp7TrailReadFacts premises were already present at "
        "1fe22d9 and are unchanged; reachable definitions identical to ed866f6" + pr)

# ---------------- a5dd64b: PROGRAM SOURCE change (PercolatorVault.handleCancelVaultAmmExit, #189) ----------------
SRC189 = ("EQUIVALENT-with-source-change (a5dd64b, #189): statement and section context unchanged; the only reachable change is "
          "PercolatorVault.handleCancelVaultAmmExit (Op 8) — the whole `totalPendingShares > 0` branch (shortfall gate + #181 unlock guard) is "
          "replaced by `require totalPendingShares == 0`; certified vault constants re-pinned (63288 B, 593c60c7…). Op 8 can now only fail more "
          "often; no ledger row concludes Op 8 succeeds (the only Op 8 row is success → preconditions, still true via its `pending = 0` disjunct; the "
          "sharper `pending = 0` fact is AbstractVaultCancelPendingGuard). Mainnet round-13 vault bytes still contain the ORIGINAL Op 8")
SRC189_ROWS = ['TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi', 'TypedCertifiedPercolatorVault.certified_percolatorVault_request_delayed_exists', 'TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists', 'TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout', 'TypedVaultQueueStory.compiled_lp_a_exit_liveness', 'TypedVaultQueueNiTrace.compiled_vault_queue_ni', 'TypedVaultWithdrawSpotSafety.dispatch_diverged_active_leg_rejects', 'TypedVaultDepositNoDilution.dispatch_spot_no_dilution', 'TypedVaultDepositNavPost.dispatch_spot_no_dilution_final_nav', 'TypedCertifiedPercolatorVault.entry_ok_iff', 'TypedSameSlotPool.fresh_slot_net', 'TypedSameSlotPool.fresh_slot_payout', 'TypedVaultAuditSpecs.op8_full_preconditions_and_symmetric_ungriefability', 'TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness', 'TypedVaultDepositWitnessFinal.open_vault_deposit_dispatch_no_dilution_witness', 'TypedVaultWithdrawSpotSafety.resolved_zero_feed_withdrawal_witness', 'TypedVaultCancelExists.vault_cancel_dispatch_exists', 'TypedCancelRequeue.vault_cancel_request_exists', 'TypedCancelRequeue.vault_cancel_requeue_cap_growth', 'TypedShareLedgerVaultTrace.vault_compiled_trace_bootstrapped_dead_immutable', 'TypedShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger', 'TypedVaultOpenTrailGeneral.vault_delayed_request_and_dispatch_general', 'TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7', 'TypedShareLedgerVault.vault_dispatch_cancel_run', 'TypedVaultLpHistory.vault_lp_history_rule_bounded_ni', 'TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni', 'TypedEntrypointDispatch.vault_request_delayed_exists', 'TypedVaultWithdrawSpotSafety.vault_stalled_oracle_winddown_exit_exists', 'TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general', 'TypedEntrypointDispatch.vault_withdraw_delayed_exists', 'TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch', 'TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7', 'TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end', 'TypedVaultCpiDischarge.vault_withdraw_end_to_end_witness', 'TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7', 'TypedVaultLpNonVacuity.witness_history_cancel_headline', 'TypedVaultLpNonVacuity.witness_history_deposit_headline', 'TypedVaultLpNonVacuity.witness_history_positive_withdraw_headline', 'TypedVaultLpRequestWitness.witness_history_requestWithdraw_headline', 'TypedVaultLpCompiledWitness.witness_vaultSetMatcherCpi_headline']
for n in SRC189_ROWS:
    prior = [r for r in R if r[0] == V + n]
    if prior:
        o, news, verdict, reason = prior[-1]
        add(n, news, verdict, reason + " || " + SRC189)
    else:
        add(n, [n], "EQUIVALENT", SRC189)

# ---------------- aacdf43 (reward open-witness cone) and 5c9fdd6 (#190) ----------------
for old, new in [("TypedRewardOpenWitnessFull.openRewardDbTrace_full_lifecycle_witness", "AbstractRewardOpenWitnessFull.openRewardDbTrace_full_lifecycle_witness"),
                 ("TypedRewardOpenWitness.wStart_exec", "AbstractRewardOpenWitnessStart.wStart_exec")]:
    add(old, [new], "EQUIVALENT", "aacdf43: moved; statement and section context identical (same concrete reward lifecycle / start-epoch execution "
        "on the compiled RewardModule); only the fixture byte builders (mkAcct/put*Fn/w*Data) were consolidated")
F190 = ("5c9fdd6 (#190): the post-ed866f6 SPL frame conjunct of liq_commit_effect changed from `AcctUntouched` (except vault and, if fee > 0, "
        "metas[3]) to `AcctUntouched ∨ SPL-credited (same mint/owner/delegate, amount non-decreasing)`, and the trace-step premise "
        "ConcreteForeignVaultFrame now accepts AcctUntouchedOrSplCredited (foreign SPL inflows), i.e. a weaker step premise; neither frame was part "
        "of the 1fe22d9 baseline statement, and the charge/provenance conjuncts (SettlementExact on metas[2]'s leg for metas[1], ChargeEffect, "
        "mode-1 sf = 0, victim-pinned trace provenance) are unchanged")
for n in ["TypedBufferShortfallAccounting.transaction_settlement_origin", "TypedBufferShortfallAccounting.CounterLiquidation.compiled_liquidation_charge_effect",
          "TypedBufferShortfallAccounting.CompiledBufferStep.extract", "TypedBufferShortfallAccounting.CompiledBufferStep.event_spec",
          "TypedBufferShortfallAccounting.CompiledBufferTrace.provenance", "TypedBufferShortfallAccounting.buffer_shortfall_trace_conservation"]:
    prior = [r for r in R if r[0] == V + n]
    o, news, verdict, reason = prior[-1]
    add(n, news, verdict, reason + " || " + F190)

# ---------------- b3f23a9 (repack of the AbstractWindDownFlatWitness cone) ----------------
add("TypedWindDownFlatClaimantWitness.witness_flat_claimant_winddown_resolve_claim",
    ["AbstractWindDownFlatWitness.witness_flat_claimant_winddown_resolve_claim"], "EQUIVALENT",
    "b3f23a9: moved; statement identical; with the checker's multi-line `open` fix and module-qualifier normalization every moved "
    "definition (GenesisBookInv, AllMarketsValidStatus, BookMarginFits, …) hashes identically; the only residual delta is `mc`/`mk` — binder "
    "names in a moved def body that resolved, through the old file's `open TypedMarketSumsTransport`, to same-named defs (a false positive; "
    "TypedMarketSumsTransport.mc/mk themselves are unchanged)")

# ---------------- 4dc8a90 (#171 Tower Collapse #20) ----------------
T20 = "4dc8a90: moved; section context gains only `set_option autoImplicit false`"
def _t20(old, new, verdict, reason):
    prior = [r for r in R if r[0] == V + old]
    if prior:
        o, news, v0, r0 = prior[-1]
        add(old, [new], v0, r0 + " || " + reason)
    else:
        add(old, [new], verdict, reason)
LIQSEL = (T20 + "; hypothesis bundle Mode1MtmConditionsNoPnl.continuation now asks for the general TypedLiqMultiLegComplete.Mode1PostFreshResources "
          "only under an extra antecedent `L.posPnl = 0` (was: Mode1PostFreshResourcesNoPnl unconditionally). Under posPnl = 0 the NoPnl resources "
          "convert to the general ones exactly as the old Mode1MtmConditionsNoPnl.withPnl did, so every old hypothesis instance yields a new one; "
          "statement text identical")
_t20("TypedLiqSelected.liquidate_selected", "AbstractLiqLiveSelected.liquidate_selected", "EQUIVALENT", LIQSEL)
_t20("TypedLiqLiveSelected.liquidate_selected_live", "AbstractLiqLiveSelected.liquidate_selected_live", "EQUIVALENT", LIQSEL)
_t20("TypedLiqLiveWitness.live_stored_healthy_witness", "AbstractLiqLiveWitness.live_stored_healthy_witness", "EQUIVALENT", T20 + "; statement and definitions identical")
_t20("TypedVaultOpenDelayedFinal.open_delayed_fixture_core_facts", "AbstractVaultOpenDelayedFinal.open_delayed_fixture_core_facts", "EQUIVALENT", T20 + "; statement and definitions identical")
_t20("TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness", "AbstractVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness", "EQUIVALENT",
     T20 + "; `TypedVaultWithdrawCpi.CpiFoot` written unqualified; definitions identical")
_t20("TypedClearDeadLegFreshWitness.handleClearDeadLeg_shortfall_siblings_fresh_witness", "AbstractClearDeadLegWitness.handleClearDeadLeg_shortfall_siblings_fresh_witness",
     "EQUIVALENT", "4dc8a90: statement identical; fixture builders (BufPiece/baOfPieces/wAcct) consolidated; Op13ShortfallSiblingsFresh differs from 1fe22d9 only by an elided binder type annotation")

# ---------------- fba5b45 (TypedLiqSameMkt/TypedLiqCross -> AbstractLiqSameMkt) ----------------
for h in ["same_market_three_tx_headline_instantiation", "same_market_three_tx_no_loop_witness"]:
    add("TypedLiqSameMktWitness." + h, ["AbstractLiqSameMktWitness." + h], "EQUIVALENT",
        "fba5b45: moved; statement and section context identical; the only reachable-definition delta is the concrete fixture "
        "(wChain0/wAccts0/wMktData/… now public defs reachable from the statement, previously unresolved); the general no-loop refusal "
        "theorems (handleLiquidate_partial_after_other_markets_errors / _immediate_retry_errors / _after_mixed_mkts_errors) are SAME")

# ---------------- 3991b0c (resolve/reward witness cone via AbstractCpiWitnessKit) ----------------
def _r3991(old, new, reason):
    prior = [r for r in R if r[0] == V + old]
    if prior:
        o, news, v0, r0 = prior[-1]
        add(old, [new], v0, r0 + " || " + reason)
    else:
        add(old, [new], "EQUIVALENT", reason)
for h, f in [("completeRewardDbTrace_claimQuote_liveness", "TypedRewardBurnReachable"),
             ("completeRewardDbTrace_settleEpoch_liveness_spl_burn", "TypedRewardBurnReachable"),
             ("completeRewardDbTrace_settleEpoch_liveness_wsol_sink", "TypedRewardSinkReachable")]:
    _r3991(f + "." + h, "AbstractResolveRewardReachable." + h,
           "3991b0c: moved to AbstractResolveRewardReachable; statement and reachable definitions identical; section context gains only "
           "`set_option autoImplicit false`")
for h in ["concrete_zero_debt_full_payout_witness", "concrete_nonzero_debt_haircut_witness"]:
    _r3991("TypedResolveWinnerWitness." + h, "AbstractResolveAndRewardWitnesses." + h,
           "3991b0c: statement unchanged (WinnerWitnessPost with the same pool/capital/debt constants, body unchanged); fixture builders "
           "(wChain/w*Acct/w*Data/w*Pieces) rebuilt on AbstractCpiWitnessKit; unused local notations dRd/sRd removed from the section; "
           "the #184 general winner exact-payout theorem is unaffected")

# ---------------- be4dc42 (TypedOpenOwnerScopedNi/History -> 23 AbstractOpenOwner* leaves) ----------------
OOWN = ("be4dc42: statement and section context unchanged; the only reachable change is the owner-scoped non-interference predicate "
        "OpenPortfolioRuleDeltaWith (now AbstractOpenOwnerDelta), whose refreshSettlement / liquidation / windDownClear / resolvedClaim rule "
        "bodies and identity conjunct were factored into abbrevs RefreshTxRulesBody(+RefreshTxCore) / LiqTxRulesBody / ClearTxRulesBody(+ClearTxTail) "
        "/ ClaimTxRulesBody(+ClaimTxCore) / PflIdentity with identical parameter names; inlining them reproduces the 3991b0c inductive "
        "token-for-token (checked mechanically). Same constructors, same compiled-handler premises, same deltas")
def _oown(old, new):
    prior = [r for r in R if r[0] == V + old]
    if prior:
        o, news, v0, r0 = prior[-1]
        add(old, news if news else [new], v0, r0 + " || " + OOWN)
    else:
        add(old, [new], "EQUIVALENT", OOWN)
_oown("TypedOpenOwnerScopedHistory.open_owner_scoped_history_delta", "AbstractOpenOwnerHistory.open_owner_scoped_history_delta")
for n in ["TypedVaultLpStepProof.step_vaultWithdrawCpi_ni", "TypedVaultLpHistory.vault_lp_delta_no_unpinned_matcher_fill",
          "TypedVaultLpHistory.vault_lp_history_rule_bounded_ni", "TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni"]:
    _oown(n, n)

# ---------------- 0680048 (#171 collapse #19: TypedOpenStep* / TypedIncClaimWitness*) ----------------
add("TypedIncClaimWitness.inc_two_lp_claim_liveness_witness", ["AbstractIncClaimWitness.inc_two_lp_claim_liveness_witness"], "EQUIVALENT",
    "0680048: moved; statement and section context identical (same concrete two-LP init/submit/claim compiled IncentivesModule chain); "
    "only the fixture builders changed (setU8/setU32/setU64/setPk/wAcctsOf -> putB/mkBuf/pkEqb/wAcctList, mkWChain rebuilt); the general "
    "story theorem inc_two_lp_claim_liveness_story is SAME")

# ---------------- c875d41 (#171 #24: TypedVaultOpen family -> AbstractVaultOpen leaves) ----------------
VOPEN = ("c875d41: moved; hypotheses (incl. the core-op7 linkage / PayContractTrail / HdrN / NavHyp / FreshHypN / B1HypFull premises) "
         "unchanged; section context gains only `set_option autoImplicit false`")
VPOST = ("; the conclusion's WithdrawPostFull + payoutOfFull cap equations + receipt-reset conjuncts are folded verbatim into abbrev "
         "DelayedWithdrawTrailPost / DelayedReqWithdrawTailPost (AbstractVaultOpenCompose) — inlining them with the call's arguments reproduces the "
         "0680048 statement exactly (checked mechanically), so the exact delayed-payout amount and total-pending accounting are unchanged")
def _vopen(old, new, extra):
    prior = [r for r in R if r[0] == V + old]
    if prior:
        o, news, v0, r0 = prior[-1]
        add(old, [new], v0, r0 + " || " + VOPEN + extra)
    else:
        add(old, [new], "EQUIVALENT", VOPEN + extra)
for o, n in [("TypedVaultOpenDelayedDischarge.handleWithdrawVault_delayed_of_core_op7", "AbstractVaultOpenCompose.handleWithdrawVault_delayed_of_core_op7"),
             ("TypedVaultOpenTrailGeneral.vault_delayed_request_and_dispatch_general", "AbstractVaultOpenTrailFinal.vault_delayed_request_and_dispatch_general"),
             ("TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7", "AbstractVaultOpenCompose.vault_delayed_request_and_dispatch_of_core_op7"),
             ("TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general", "AbstractVaultOpenTrailFinal.vault_withdraw_delayed_dispatch_general"),
             ("TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7", "AbstractVaultOpenCompose.vault_withdraw_delayed_of_core_op7")]:
    _vopen(o, n, VPOST)
for o, n in [("TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7", "AbstractVaultOpenCompose.handleWithdrawVault_open_lp_of_core_op7"),
             ("TypedVaultOpenDelayedDischarge.linked_core_op7_trail_exists", "AbstractVaultOpenCpi.linked_core_op7_trail_exists"),
             ("TypedVaultOpenDelayedFinal.open_delayed_fixture_core_facts", "AbstractVaultOpenDelayedFinal.open_delayed_fixture_core_facts"),
             ("TypedVaultOpenDelayedDischarge.payContractTrail5x_of_core_op7", "AbstractVaultOpenPay.payContractTrail5x_of_core_op7"),
             ("TypedVaultOpenDelayedDischarge.payContractTrail_of_core_op7", "AbstractVaultOpenPay.payContractTrail_of_core_op7"),
             ("TypedVaultOpenDelayedWitness.requested_delayed_open_op7_incompatible", "AbstractVaultOpenDispatch.requested_delayed_open_op7_incompatible"),
             ("TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7", "AbstractVaultOpenCompose.vault_withdraw_open_lp_of_core_op7")]:
    _vopen(o, n, "; statement and reachable definitions identical")
prior = [r for r in R if r[0] == V + "TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi"]
o, news, v0, r0 = prior[-1]
add("TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi", ["AbstractVaultOpenCompose.handleWithdrawVault_open_lp_of_core_op7"], v0,
    r0 + " || c875d41: replacement handleWithdrawVault_open_lp_of_core_op7 moved to AbstractVaultOpenCompose, statement identical")

# ---------------- 099e65c (#171 #15: TypedVaultDepositWitness -> AbstractVaultDeposit*) ----------------
_old = "TypedVaultDepositWitnessFinal.open_vault_deposit_dispatch_no_dilution_witness"
_prior = [r for r in R if r[0] == V + _old]
_note = ("099e65c: moved to AbstractVaultDepositWitness; statement identical (same concrete PercolatorVault.dispatch deposit, NAV 1000 -> 2000, "
         "shares 1000 -> 2000, no-dilution inequality); section context gains only `set_option autoImplicit false`. The dependency cone grew by "
         "130 definitions because the fixture state s0/vault/vaultPfl/mkt is now built from named public pieces (dexPieces/vaultPieces/…/"
         "fastSerializeLinkedTx), which reach unchanged program constants and kernels; no previously reachable definition changed (the only "
         "'changed' entries, dispatch/getClockSlot, are short-name sets gaining other unchanged dispatch functions). General no-dilution theorems "
         "(dispatch_spot_no_dilution, dispatch_spot_no_dilution_final_nav) are SAME")
if _prior:
    _o, _news, _v, _r = _prior[-1]
    add(_old, ["AbstractVaultDepositWitness.open_vault_deposit_dispatch_no_dilution_witness"], _v, _r + " || " + _note)
else:
    add(_old, ["AbstractVaultDepositWitness.open_vault_deposit_dispatch_no_dilution_witness"], "EQUIVALENT", _note)

# ---------------- 9fde894 (#171: shared vault withdrawal pricing / execution / settlement) ----------------
_note9fd = ("9fde894: every statement and section context in the vault WITHDRAW cone is unchanged; the shared definitions were checked "
    "by inlining: Header (TypedVaultWithdrawExists) is token-identical to the old HdrN structure (now `abbrev HdrN := Header`), old Hdr "
    "is exactly Header 11 (only `decide (11 >= 11)` vs `decide (n >= 11)` at n=11); CoreVaultWithdrawPaymentContract / "
    "CoreVaultWithdrawTrailPaymentContract / ...5x now = `Payment GateWords|FiveImGateWords s percProg vaultPfl destTok dexVault (VL|VLTrail ...) amount`, "
    "whose body after parameter substitution is token-identical to the old inline bodies (same CPI spec, exact +amount dest / -amount vault "
    "equations, no-overflow, amount <= vault balance, gate words) modulo redundant parentheses; GateWords/FiveImGateWords moved byte-identical "
    "to AbstractVaultWithdrawPricing; CpiFoot is now the lean-svm CpiCommitted.CpiFoot export (pin 24dcb46 unchanged), byte-identical body; "
    "SpotLeg/adverse/spotEquity moved byte-identical (spotEquity drops an inferred `: Nat`); PoolBounds inlines to the old two payout "
    "inequalities exactly; terminalWithdrawalPost = stepPost of the same dispatch (stepPost is the same match). Certified ELF row keeps "
    "CheckedArtifact/CheckedCursorRuntimeObligations/CheckedCursorMachineOutcome as reviewed at d272de1. Program source unchanged since a5dd64b")
for _old, _new in [
    ("TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists", None),
    ("TypedVaultWithdrawSpotSafety.checked_live_spot_equity_equals_nav", None),
    ("TypedVaultQueueStory.compiled_lp_a_exit_liveness", None),
    ("TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists", None),
    ("TypedVaultOpenDelayedDischarge.handleWithdrawVault_delayed_of_core_op7", None),
    ("TypedVaultCpiDischarge.handleWithdrawVault_end_to_end", None),
    ("TypedVaultWithdrawFinal.handleWithdrawVault_flat_exists", None),
    ("TypedVaultWithdrawFull.handleWithdrawVault_full_exists", None),
    ("TypedVaultWithdrawFull.handleWithdrawVault_open_lp_exists", None),
    ("TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7", None),
    ("TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity", None),
    ("TypedVaultWithdrawSpotSafety.handleWithdrawVault_winddown_without_live_feed_exists", None),
    ("TypedVaultOpenDelayedDischarge.linked_core_op7_trail_exists", None),
    ("TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness", None),
    ("TypedVaultOpenDelayedDischarge.payContractTrail5x_of_core_op7", None),
    ("TypedVaultOpenDelayedDischarge.payContractTrail_of_core_op7", None),
    ("TypedVaultWithdrawSpotSafety.resolved_zero_feed_withdrawal_witness", None),
    ("TypedVaultOpenTrailGeneral.vault_delayed_request_and_dispatch_general", None),
    ("TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7", None),
    ("TypedVaultWithdrawFull.vault_delayed_request_and_withdraw_pos_cross_tx", None),
    ("TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general", None),
    ("TypedEntrypointDispatch.vault_withdraw_delayed_exists", None),
    ("TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch", None),
    ("TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7", None),
    ("TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end", None),
    ("TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7", None),
    ("TypedVaultWithdrawFull.withdrawSafety_open_one_market_witness", None),
    ("TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi", None),
    ("TypedVaultWithdrawSpotSafety.compiled_pricing_le_spot_equity", "AbstractVaultWithdrawPricing.compiled_pricing_le_spot_equity"),
    ("TypedVaultWithdrawSpotSafety.queued_payout_le_live", "AbstractVaultWithdrawPricing.queued_payout_le_live"),
]:
    _extra = ""
    if _old.endswith("compiled_pricing_le_spot_equity"):
        _extra = ("; moved to AbstractVaultWithdrawPricing; conclusion `payout*total <= burn*equity /\\ (total-burn)*equity <= total*(equity-payout)` "
                  "now spelled `PoolBounds burn total equity payout`, which unfolds to exactly those two inequalities; hypotheses/ctx unchanged")
    if _old.endswith("queued_payout_le_live"):
        _extra = "; moved to AbstractVaultWithdrawPricing; statement identical except hypothesis name h -> run; payout <= live unchanged; ctx unchanged"
    if _old.endswith("withdrawSafety_open_one_market_witness"):
        _extra = "; section ctx gains `variable {q : Ptr} {s w : SvmState}` but the statement mentions none free (s is bound by the existential), so no hypothesis enters"
    _prior = [r for r in R if r[0] == V + _old]
    if _prior:
        _o, _news, _v, _r = _prior[-1]
        add(_old, [_new] if _new else _news, _v, _r + " || " + _note9fd + _extra)
    else:
        add(_old, [_new or _old], "EQUIVALENT", _note9fd + _extra)

# ---------------- 9c040b8 (#171: TypedVaultQueue* strangled onto lean-svm SharePoolAuto/MathSpecs) ----------------
_note9c0 = ("9c040b8: statement and section context of the compiled LP-A queued-exit story unchanged (exact queued payout, liveness, "
    "same hypotheses, still compiled-level). Only changed deps: LossBudget / LossBudget.zero / ceilDiv now exported from lean-svm "
    "(SharePoolAuto, MathSpecs) at the unchanged pin 24dcb46: LossBudget has the same num/den fields (Prop field denPos -> hDen), "
    "zero = <0,1>, ceilDiv a d = (a + d - 1) / d byte-identical (MathSpecs, not the guarded WaterfallAlgebra variant); addStep and "
    "LossBoundedRatio bodies identical. No new sorry/axiom/native_decide")
for _old in ["TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout", "TypedVaultQueueStory.compiled_lp_a_exit_liveness"]:
    _prior = [r for r in R if r[0] == V + _old]
    _o, _news, _v, _r = _prior[-1]
    add(_old, _news, _v, _r + " || " + _note9c0)

# ---------------- 6ad27d5..c126224 (#192 PROGRAM CHANGE: Op 13 ClearDeadLeg on ACTIVE cap-0 dust legs) ----------------
_note6ad = ("EQUIVALENT-under-program-change 6ad27d5 (#192): statement and section context unchanged; the only changed reachable "
    "definitions are Core.Kernels.closeSingleLegSide (ACTIVE branch guard oi == 0 -> oi == 0 || legCloseCap rawB oi r == 0, oi kept, "
    "raw -= rawB, adl re-derived) and the newly reached legCloseCap (floor rawB*oi/raw), plus for certified_core_* the core ELF pin "
    "(expectedElfSize 113504 -> 113664, sha f42021c4... -> a79323f1...), so the theorem is re-proved against the new kernel/ELF "
    "(subject to the full proof + strict ELF build). oi <= raw preservation (closeSingleLegSide_preserves_oiLeRaw) keeps its "
    "statement; new branch discharged by active_dust_oi_le_raw (cap 0 => rawB*oi < raw => oi <= raw - rawB). No new sorry/axiom/native_decide; lean-svm pin unchanged")
_rows6ad = ['TypedAgavePoolHistoryProjection.agaveTrace_general_pool_nav', 'TypedAgavePoolHistoryProjection.agaveTrace_projects_committedPoolHistory', 'TypedAuthenticInterleavedPoolHistory.interleaved_agave_module_pool_nav', 'TypedBufDelayedExitEndToEnd.buf_delayed_exit_end_to_end', 'TypedBufDelayedExitEndToEnd.compiled_ins_buf_queue_cumCharged_eq_of_end', 'TypedBufDelayedExitGenesis.buf_delayed_exit_from_genesis_other_users', 'TypedBufDelayedExitWdEnd.bufWd_endToEnd', 'TypedBufDelayedExitWitness.buf_delayed_exit_multi_user_witness', 'TypedBufferNavAndBounty.combinedBufTrace_refines_bufferTrace', 'TypedBufferShortfallAccounting.CompiledBufferStep.event_spec', 'TypedBufferShortfallAccounting.CompiledBufferStep.extract', 'TypedBufferShortfallAccounting.CompiledBufferTrace.counterTrace', 'TypedBufferShortfallAccounting.CompiledBufferTrace.provenance', 'TypedBufferShortfallAccounting.CounterLiquidation.compiled_liquidation_charge_effect', 'TypedBufferShortfallAccounting.CounterLiquidation.mode0_effect', 'TypedBufferShortfallAccounting.CounterLiquidation.mode1_effect', 'TypedBufferShortfallAccounting.buffer_shortfall_trace_conservation', 'TypedBufferShortfallAccounting.clearDeadLeg_charge_effect', 'TypedBufferShortfallAccounting.compiled_clearDeadLeg_charge_effect', 'TypedBufferShortfallAccounting.compiled_depositBuffer_counter_frame', 'TypedBufferShortfallAccounting.compiled_takeover_counter_frame', 'TypedBufferShortfallAccounting.compiled_withdrawBuffer_counter_frame', 'TypedBufferShortfallAccounting.counterTrace_modular', 'TypedBufferShortfallAccounting.counter_certificate_trace_conservation', 'TypedBufferShortfallAccounting.liq_prefix_state_with_mode', 'TypedBufferShortfallAccounting.nonbankrupt_ops_never_charge_buffer', 'TypedBufferShortfallAccounting.transaction_settlement_origin', 'TypedCertifiedCore.certified_core_chain_step_preserves_globalInv', 'TypedCertifiedCore.certified_core_refines_dispatch_err', 'TypedCertifiedCore.certified_core_refines_dispatch_ok', 'TypedCertifiedCore.entry_ok_iff', 'TypedChainComposition.typed_of_exec', 'TypedClearDeadLegFresh.core_dispatch_clearDeadLeg_shortfall_siblings_fresh', 'TypedClearDeadLegFresh.handleClearDeadLeg_shortfall_siblings_fresh', 'TypedClearDeadLegFreshWitness.handleClearDeadLeg_shortfall_siblings_fresh_witness', 'TypedCloseAccountExists.closeAccount_concrete_witness', 'TypedCloseAccountExists.op19_closeAccount_dispatch_exists', 'TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists', 'TypedCoreCpiDischarge.core_dispatch_withdrawCollateral', 'TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end', 'TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end', 'TypedCoreCpiDischarge.handleWithdrawK_end_to_end', 'TypedCoreCpiDischarge.handleWithdraw_end_to_end', 'TypedCoreExactRules.adlActive_winddown_iff_adl_guard', 'TypedCoreExactRules.handleLiquidate_active_preserves_adl_min_or_winddown', 'TypedCoreExactRules.handleLiquidate_rejects_healthy_victim', 'TypedCoreExactRules.handleLiquidate_trigger_and_exact_fee', 'TypedCoreExactRules.mode0_winddown_iff_adl_guard', 'TypedCoreExactRules.op12_anti_selective_sibling_fresh', 'TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws', 'TypedCoreOwnerScopedNi.core_unconditional_flat_withdraw_with_owner_other_txs', 'TypedCorePoolHistoryProjection.authenticCpi_f13_wellFormed_compatible', 'TypedCorePoolHistoryProjection.history_pool_nav', 'TypedCoreUnconditionalExit.core_dispatch_preserves_flat_nondelegated', 'TypedEntrypointDispatch.core_entrypoint_exit_exists', 'TypedEntrypointDispatch.core_entrypoint_noninterference', 'TypedEntrypointDispatch.core_entrypoint_protocol', 'TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonlosing', 'TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonzero_oi', 'TypedGeneralLiveness.op17_claimResolved_final_sweep', 'TypedGenesisFlatExit.core_unconditional_flat_withdraw_from_genesis', 'TypedGenesisNonFlatExits.ins_delayed_request_and_withdraw_from_genesis', 'TypedGenesisNonFlatExits.op7_withdraw_open_multiLeg_from_genesis', 'TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end', 'TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end', 'TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end', 'TypedInsDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users', 'TypedInsDelayedExitMath.compiled_ins_buf_queue_summary', 'TypedInsNoDilutionStep.full_step_preserves_lp_holding', 'TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace', 'TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_pay_lift', 'TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_settlement', 'TypedInsResolvedExitEndToEnd.ins_resolved_delayed_exit_end_to_end', 'TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis', 'TypedInsResolvedExitWitness.ins_resolved_delayed_exit_5stage_witness', 'TypedInsResolvedExitWitnessDep.stage2_lpB_deposit', 'TypedInsResolvedExitWitnessSteps3a.stage3a_refresh_winner', 'TypedInsResolvedExitWitnessSteps3b.stage3b_liquidate_bankrupt', 'TypedInsResolvedExitWitnessStepsA.stage2a_core_deposit_insurance', 'TypedInsResolvedExitWitnessStepsA.stage2b_lpB_deposit_mod', 'TypedInsResolvedExitWitnessStepsB.stage3a_refresh_winner', 'TypedInsResolvedExitWitnessStepsB.stage3b_liquidate_bankrupt', 'TypedInsResolvedExitWitnessWd.stage5_resolved_withdraw', 'TypedLiqBankruptcyFee.mode0_handleLiquidate_zero_fee', 'TypedLiqCallFee.handleLiquidate_call_fee_and_capital', 'TypedLiqCrossNoLoop.handleLiquidate_partial_after_other_markets_errors', 'TypedLiqLiveSelected.liquidate_selected_live', 'TypedLiqLiveWitness.live_stored_healthy_witness', 'TypedLiqMode1Chain.undercollateralized_portfolio_admits_liquidation', 'TypedLiqMode1Dispatch.core_dispatch_liquidate_mode1_exact', 'TypedLiqMode1Dispatch.handleLiquidate_mode1_exact_nonvacuous', 'TypedLiqMode1Headline.handleLiquidate_mode1_exact', 'TypedLiqMultiLegComplete.CoverageWitness.complete_theorem_instantiation_witness', 'TypedLiqMultiLegComplete.multiLeg_equity_below_mm_liquidation_complete', 'TypedLiqMultiLegComplete.multiLeg_mode0_constructive', 'TypedLiqMultiLegComplete.multiLeg_mode1_mtm_constructive', 'TypedLiqMultiLegCover.multiLeg_mode1_general_constructive', 'TypedLiqMultiLegExists.multiLeg_mode0_constructive', 'TypedLiqMultiLegFinal.multiLeg_mode1_mtm_constructive', 'TypedLiqNoLoop.handleLiquidate_partial_immediate_retry_errors', 'TypedLiqNoLoop.handleLiquidate_partial_second_errors_of_post', 'TypedLiqPartialRem.handleLiquidate_partial_post_healthy', 'TypedLiqPhases.liqPostFresh_split', 'TypedLiqSameMktNoLoop.handleLiquidate_partial_after_mixed_mkts_errors', 'TypedLiqSameMktWitness.same_market_three_tx_headline_instantiation', 'TypedLiqSameMktWitness.same_market_three_tx_no_loop_witness', 'TypedLiqSelected.liquidate_selected', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_eff_slack', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_no_gain', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_plus_gain', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_freeCap_plus_lockedMm', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_notional_bps', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_raw_slack', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_unhaircutted_uniform', 'TypedLiquidationExists.bankrupt_or_dead_portfolio_admits_unsigned_liquidation', 'TypedLiquidationExists.liquidate_mode0_constructive', 'TypedLiveRefresh.dispatch_refreshLeg_active_exists', 'TypedLiveWinnerSeq.permissionless_live_realize_flat_winner_exact_seq', 'TypedMode4BothImDispatch.dispatch_op23_bothIm', 'TypedMode4BothImDispatch.entrypoint_op11_bothIm', 'TypedMode4BothImDispatch.entrypoint_op23_bothIm', 'TypedMode4BothImOp11.dispatch_op11_bothIm', 'TypedMultiDexIsolation.multiDex_other_dex_preserves_world', 'TypedMultiDexUnscopedExit.multiDex_core_flat_withdraw_from_genesis', 'TypedMultiDexUnscopedExit.multiDex_portfolio_le_vault_from_genesis', 'TypedMultiMarketOutageExit.multiMarket_withdraw_stale_sibling_ok', 'TypedMultiMarketOutageExit.op10_refreshLeg_constructive', 'TypedMultiMarketOutageExit.op7_withdraw_open_constructive', 'TypedOp23BatchDispatch.dispatch_op23_reducing_batch_exists', 'TypedOp23CloseLongCor.dispatch_oracleAmm_close_long_mode1_adl_exists', 'TypedOp23CloseShortCor.dispatch_oracleAmm_close_short_mode4_exists', 'TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_entry_exists', 'TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_exists', 'TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeLong_mode4_exists', 'TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeShort_mode4_exists', 'TypedOp23LpGrowWitness.issue157_all_three_lp_regimes_witnessed', 'TypedOp23LpGrowWitnessA.witness_caseA_lpOpen_fromFlat_oracleAmm', 'TypedOp23LpGrowWitnessAmm.gRunMode4Entry', 'TypedOp23LpGrowWitnessB.witness_caseB_lpGrow_sameSide_oracleAmm', 'TypedOp23LpGrowWitnessC.witness_caseC_lpFlip_twoTx_oracleAmm', 'TypedOp23OracleAmmDispatch.dispatch_oracleAmm_reducing_adl_exists', 'TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_exists', 'TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_of_cpiReady', 'TypedOp23SettledCloseLongCor.dispatch_oracleAmm_close_long_mode1_settled_exists', 'TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists', 'TypedOp23SettledWitness.witness_op23_winning_long_settled', 'TypedOp23SettledWitnessK2.witness_op23_k2_multi_offer_settled', 'TypedOpenOwnerScopedHistory.open_owner_scoped_history_delta', 'TypedOpenStepLiqTx.handleLiquidate_step_equity', 'TypedOracleFieldFrameFinal.dispatchFrame', 'TypedOutageExit.constructive_outage_exit_claim_to_withdraw', 'TypedOutageExit.constructive_outage_exit_two_portfolio_full', 'TypedOutageExit.op7_withdraw_constructive', 'TypedReduceOnlyMultiLegDispatch.dispatch_matcher_reducing_multi_exists', 'TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory', 'TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory', 'TypedResolveDebtTrace.genesis_dispatch_resolveMarket_fronted_le_trace_debt', 'TypedResolveDebtTrace.genesis_resolve_insLp_queued_payout_loss_bound', 'TypedResolveFrontedDebt.dispatch_resolveMarket_fronted_le_uncovered_debt', 'TypedResolveWinnerClaim.claimResolvedTrace_summary', 'TypedResolveWinnerClaim.genesis_resolveMarket_claimResolved_zero_debt_full_payout', 'TypedResolveWinnerClaim.genesis_resolveMarket_claimTrace_winner_haircut_bound', 'TypedResolveWinnerGenesisWitness.concrete_genesis_zero_debt_resolve_witness', 'TypedResolveWinnerHaircut.dispatch_resolveMarket_winner_haircut_le_uncovered_debt', 'TypedResolveWinnerHaircut.genesis_dispatch_resolveMarket_winner_haircut_le_trace_debt', 'TypedResolveWinnerWitness.concrete_nonzero_debt_haircut_witness', 'TypedResolveWinnerWitness.concrete_zero_debt_full_payout_witness', 'TypedRewardOpenTrace.openRewardDbTrace_claimQuote_liveness', 'TypedRewardOpenWitness.wStart_exec', 'TypedRewardOpenWitnessFull.openRewardDbTrace_full_lifecycle_witness', 'TypedToken2022Chain.LiquidationLift.fee_stage', 'TypedToken2022Chain.NonVacuity.genesis_step', 'TypedToken2022Chain.NonVacuity.test92_genesis_thaw_core_witness', 'TypedToken2022Chain.token2022_step_preserves_globalInv', 'TypedToken2022Chain.token2022_trace_preserves_globalInv', 'TypedTokenOwnerPin.companion_coreCpi_ownerPin', 'TypedTokenOwnerPin.companion_linkedCore_ownerPin', 'TypedTradeAndLiqSpecs.handleClearDeadLeg_spec', 'TypedTradeWire1.handleClearDeadLeg_core_spec', 'TypedVaultCpiDischarge.handleWithdrawVault_end_to_end', 'TypedVaultCpiDischarge.pv_coreFacts_offCurve', 'TypedVaultCpiDischarge.pv_coreFacts_pda', 'TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end', 'TypedVaultCpiDischarge.vault_withdraw_end_to_end_witness', 'TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch', 'TypedVaultDepositNavPost.dispatch_spot_no_dilution_final_nav', 'TypedVaultDepositNoDilution.dispatch_spot_no_dilution', 'TypedVaultDepositNoDilution.handleDepositVault_spot_no_dilution', 'TypedVaultDepositWitnessFinal.open_vault_deposit_dispatch_no_dilution_witness', 'TypedVaultLpCompiledWitness.witness_vaultSetMatcherCpi_headline', 'TypedVaultLpHistory.vault_lp_delta_no_unpinned_matcher_fill', 'TypedVaultLpHistory.vault_lp_history_rule_bounded_ni', 'TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni', 'TypedVaultLpNonVacuity.witness_history_cancel_headline', 'TypedVaultLpNonVacuity.witness_history_deposit_headline', 'TypedVaultLpNonVacuity.witness_history_positive_withdraw_headline', 'TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi', 'TypedVaultLpRequestWitness.witness_history_requestWithdraw_headline', 'TypedVaultLpStepProof.step_vaultWithdrawCpi_ni', 'TypedVaultLpStepProof.vault_takeover_cpi_preserves_world_inv', 'TypedVaultLpTakeoverCert.feeBlock_frame_and_room', 'TypedVaultLpTakeoverCore.core_liquidate_takeover_keeper_delta', 'TypedVaultOpenDelayedDischarge.handleWithdrawVault_delayed_of_core_op7', 'TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7', 'TypedVaultOpenDelayedDischarge.linked_core_op7_trail_exists', 'TypedVaultOpenDelayedDischarge.payContractTrail5x_of_core_op7', 'TypedVaultOpenDelayedDischarge.payContractTrail_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7', 'TypedVaultOpenDelayedFinal.open_delayed_fixture_core_facts', 'TypedVaultOpenTrailGeneral.vault_delayed_request_and_dispatch_general', 'TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general', 'TypedVaultQueueNiTrace.compiled_vault_queue_ni', 'TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout', 'TypedVaultQueueStory.compiled_lp_a_exit_liveness', 'TypedWindDownAndLiveness.op10_probeBankrupt_constructive', 'TypedWindDownAndLiveness.op14_startWindDown_constructive', 'TypedWindDownAndLiveness.op16_resolveMarket_constructive', 'TypedWindDownAndLiveness.op17_claimResolved_constructive', 'TypedWindDownClearClaim.winddown_drain_resolve_same_claimants', 'TypedWindDownComplete.claim_step', 'TypedWindDownComplete.winddown_settled_zero_oi_clear_sequence', 'TypedWindDownComplete.winddown_zero_oi_exit_claim_prefix', 'TypedWindDownFlatClaimantWitness.witness_flat_claimant_winddown_resolve_claim', 'TypedWindDownGenesisFull.winddown_composed_exit_from_genesis_book', 'TypedWindDownLosingComplete.drain_mixed_oi_zero', 'TypedWindDownLosingComplete.winddown_mixed_drain_resolve_claim', 'TypedWindDownLosingComplete.winddown_three_leg_mixed_sibling_witness', 'TypedWindDownLosingLeg.op10_probeBankrupt_winddown_constructive', 'TypedWindDownLosingLeg.op10_refreshLeg_winddown_zero_shortfall_constructive', 'TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive', 'TypedWindDownLosingLeg.probe_and_clear_losing_step', 'TypedWindDownMulti.probeBankrupt_sequence_marks_all_bankrupt_legs', 'TypedWindDownMulti.winddown_all_claimants_rounding_bound', 'TypedWindDownMulti.winddown_zero_oi_exit_all_claimants', 'TypedWindDownReachablePlan.reachable_winddown_composed_exit_from_genesis', 'TypedWindDownTrace.op13_clearDeadLeg_constructive', 'TypedWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain', 'TypedWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain', 'TypedWinnerFrontedMultiLegDirectChain.winner_fronted_multiLeg_op23_op7_direct_chain', 'TypedWinnerFrontedMultiLegOp23.op23_oracleAmm_close_both_sides_commit_step', 'TypedWinnerFrontedMultiLegOp23Core.op23_dispatch_both_sides', 'TypedWinnerFrontedMultiLegSetup.op7_multiLeg_step_from_realized', 'TypedWinnerFrontedMultiLegShortWitness.winner_fronted_multiLeg_short_partial_withdraw_witness', 'TypedWinnerFrontedMultiLegWitness.winner_fronted_multiLeg_long_partial_withdraw_witness', 'TypedWinnerFrontedWitness.winner_fronted_op23_op10_op7_concrete_witness', 'TypedWinnerPayoutChain.winner_open_close_realise_withdraw_exact_payout', 'TypedWithdrawOpenMultiLeg.op7_withdraw_open_multiLeg_live_constructive', 'TypedWithdrawOpenMultiLeg.op7_withdraw_two_leg_live_witness']
for _old in _rows6ad:
    _prior = [r for r in R if r[0] == V + _old]
    if _prior:
        _o, _news, _v, _r = _prior[-1]
        add(_old, _news, _v, _r + " || " + _note6ad)
    else:
        add(_old, [_old], "EQUIVALENT", _note6ad)

# ---------------- 14c4c52 (#194 PROGRAM CHANGE: PercolatorVault Op 9 SettleMaturedWithdrawVault) ----------------
_note14c = ("EQUIVALENT-under-program-change 14c4c52 (#194): statement and section context unchanged; only changed reachable "
    "definitions are PercolatorVault.dispatch (new `op == 9 -> handleSettleMaturedWithdrawVault` arm) / the new handler, and "
    "for certified_percolatorVault_* the vault ELF pin (63288/593c60c7... -> 69120/abffc019...); re-proved against the new "
    "dispatch subject to the full proof + strict ELF build")
_weak14c = ("WEAKER 14c4c52 (#194): statement text unchanged but the adversary step relation it quantifies over was narrowed: "
    "PoolFlowStep.vaultExecute / VaultCompiledStepNoSelf.execute gained `noSettle : byteArrayRead ix 0 ≠ 9`, and the "
    "`kind` disjunct of CompiledVaultQueueStep / CompiledVaultLiveQueueStep.vaultQueueOp went from `9 ≤ op` to `10 ≤ op` "
    "with no Op 9 constructor. Before, Op 9 was the invalid-opcode reject and was covered; now the PERMISSIONLESS Op 9 "
    "(any keeper, on any matured receipt) is outside every trace, so the share-ledger / same-slot pool / queue-NI / "
    "LP-A exact-payout+liveness guarantees say nothing about traces where a third party runs Op 9. Upstream says so itself "
    "(TypedShareLedgerVaultWithdrawFinal.lean:437 'its chain-level share-ledger refinement is not proved here'). "
    "Handler-level Op 9 facts exist (AbstractVaultDustSettle*: compiled_settle_pays_request_owner, "
    "compiled_settle_matured_accounting, compiled_settle_payout) but are not composed into these traces")
for _old in ['TypedCancelRequeue.vault_cancel_request_exists', 'TypedCancelRequeue.vault_cancel_requeue_cap_growth', 'TypedCertifiedPercolatorVault.certified_percolatorVault_request_delayed_exists', 'TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists', 'TypedCertifiedPercolatorVault.entry_ok_iff', 'TypedEntrypointDispatch.vault_request_delayed_exists', 'TypedEntrypointDispatch.vault_withdraw_delayed_exists', 'TypedSameSlotPool.fresh_slot_net', 'TypedSameSlotPool.fresh_slot_payout', 'TypedShareLedgerVault.vault_dispatch_cancel_run', 'TypedShareLedgerVaultTrace.vault_compiled_trace_bootstrapped_dead_immutable', 'TypedShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger', 'TypedVaultCancelExists.vault_cancel_dispatch_exists', 'TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end', 'TypedVaultCpiDischarge.vault_withdraw_end_to_end_witness', 'TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch', 'TypedVaultDepositNavPost.dispatch_spot_no_dilution_final_nav', 'TypedVaultDepositNoDilution.dispatch_spot_no_dilution', 'TypedVaultDepositWitnessFinal.open_vault_deposit_dispatch_no_dilution_witness', 'TypedVaultLpCompiledWitness.witness_vaultSetMatcherCpi_headline', 'TypedVaultLpHistory.vault_lp_history_rule_bounded_ni', 'TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni', 'TypedVaultLpNonVacuity.witness_history_cancel_headline', 'TypedVaultLpNonVacuity.witness_history_deposit_headline', 'TypedVaultLpNonVacuity.witness_history_positive_withdraw_headline', 'TypedVaultLpRequestWitness.witness_history_requestWithdraw_headline', 'TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7', 'TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness', 'TypedVaultOpenTrailGeneral.vault_delayed_request_and_dispatch_general', 'TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general', 'TypedVaultQueueNiTrace.compiled_vault_queue_ni', 'TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout', 'TypedVaultQueueStory.compiled_lp_a_exit_liveness', 'TypedVaultWithdrawSpotSafety.dispatch_diverged_active_leg_rejects', 'TypedVaultWithdrawSpotSafety.resolved_zero_feed_withdrawal_witness', 'TypedVaultWithdrawSpotSafety.vault_stalled_oracle_winddown_exit_exists']:
    _prior = [r for r in R if r[0] == V + _old]
    _weakrow = _old in ['TypedSameSlotPool.fresh_slot_net', 'TypedSameSlotPool.fresh_slot_payout', 'TypedShareLedgerVaultTrace.vault_compiled_trace_bootstrapped_dead_immutable', 'TypedShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger', 'TypedVaultQueueNiTrace.compiled_vault_queue_ni', 'TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout', 'TypedVaultQueueStory.compiled_lp_a_exit_liveness']
    if _prior:
        _o, _news, _v, _r = _prior[-1]
        if _weakrow:
            add(_old, _news, "WEAKER", _weak14c + " || prior: " + _v + ": " + _r)
        else:
            add(_old, _news, _v, _r + " || " + _note14c)
    else:
        add(_old, [_old], "WEAKER" if _weakrow else "EQUIVALENT", _weak14c if _weakrow else _note14c)

# ---------------- d98945c/3582a39 (#171 #14: TypedOracleFieldFrame cone -> AbstractOracleField* leaves) ----------------
_n358a = ("d98945c: dispatchFrame moved to AbstractOracleFieldFrameFinal; statement identical except `TypedOracleFieldFrame.Frozen` "
    "-> `Frozen` (AbstractOracleFieldIdK.Frozen, byte-identical body); MarketOracleFieldsEq / UpdateOK moved with identical fields "
    "(binder syntax only); ctx unchanged. Still case-splits all 21 LiveOps of the current Core.dispatch (liquidate/clearDeadLeg "
    "keep_* lemmas against the #192 closeSingleLegSide); only createMarket/updateOracle excluded, updateOracle still yields UpdateOK "
    "(oracleAuth signer + strict slot progression)")
_n358b = ("d98945c: moved to AbstractOracleFieldDmp; statement identical modulo binder rename metas -> ms and implicit binder types "
    "now inferred from the same uses (c : Chain, ms : List TxAccMeta, sg, ix, hCpi, sPost); MarketOracleFieldsEq identical fields; ctx unchanged")
for _old, _new, _n in [("TypedOracleFieldFrameFinal.dispatchFrame", "AbstractOracleFieldFrameFinal.dispatchFrame", _n358a),
                       ("TypedOracleTradeIdK.dmp_frozen_of_oracleEq", "AbstractOracleFieldDmp.dmp_frozen_of_oracleEq", _n358b)]:
    _prior = [r for r in R if r[0] == V + _old]
    if _prior:
        _o, _news, _v, _r = _prior[-1]
        add(_old, [_new], _v, _r + " || " + _n)
    else:
        add(_old, [_new], "EQUIVALENT", _n)

# ---------------- bdcd0f2 (#171: TypedLiqMode1* -> AbstractLiqMode1* leaves) ----------------
_nbdcA = ("bdcd0f2: statement identical except `TypedLiqMode1.TakerGuards` -> `AbstractLiqMode1Base.TakerGuards` (body byte-identical); "
    "ctx unchanged; still a concrete mwSetup mode-1 instance. Exact mode-1 takeover headlines (handleLiquidate_mode1_exact, "
    "core_dispatch_liquidate_mode1_exact) keep their pinned fingerprints")
_nbdcB = ("bdcd0f2: target liq_prefix_state moved to AbstractLiqMode1Base with identical statement and ctx; its only changed dep LiqPrefix "
    "differs solely by `(AccountView.dataPtr x)` -> `x.dataPtr` / `(AccountView.keyPtr x)` -> `x.keyPtr` dot notation on AccountView values")
for _old, _new, _n in [("TypedLiqMode1Dispatch.handleLiquidate_mode1_exact_nonvacuous", None, _nbdcA),
                       ("TypedBufferShortfallAccounting.liq_prefix_state_with_mode", "AbstractLiqMode1Base.liq_prefix_state", _nbdcB)]:
    _prior = [r for r in R if r[0] == V + _old]
    _o, _news, _v, _r = _prior[-1]
    add(_old, [_new] if _new else _news, _v, _r + " || " + _n)

# ---------------- 85709e4 (#198 fix: vault Op 9 admitted in every compiled vault trace) ----------------
_n857 = ("85709e4 (#198 RESTORED): statement + ctx unchanged; the step relation again admits every vault opcode incl. the "
    "permissionless Op 9 with a PROVED case: VaultCompiledStepNoSelf.execute and PoolFlowStep.vaultExecute drop `noSettle` "
    "(Op 9 flow = mkSettleFlow: whole queued burn, payout min(live, exitCap) attributed to the receipt owner; other ops' flow "
    "unchanged by vaultStepFlow_eq_mk); CompiledVaultQueueStep gains vaultSettle (proved by vault_settle_commit_preserves: "
    "VaultLive kept, NAV/share non-decreasing) and CompiledVaultLiveQueueStep gains vaultSettleAuth (proved by "
    "vault_settle_dispatch_authentic, real linked Core CPI). The Op 9 constructors carry exactly the premises of the existing "
    "Op 3 constructors (hK0/hK5/VaultWithdrawCpiContract resp. hVaultMeta + protected receipt read-only); no 'no Op 9', "
    "'settle-free window' or 'Op 9 only by LP A' hypothesis. Op 9 writes to the protected receipt stay outside, as every "
    "foreign write to rKey always was. No new sorry/axiom/native_decide. Equal-or-stronger than round 15 (pre-14c4c52)")
for _old in ["TypedSameSlotPool.fresh_slot_net", "TypedSameSlotPool.fresh_slot_payout",
             "TypedShareLedgerVaultTrace.vault_compiled_trace_bootstrapped_dead_immutable",
             "TypedShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger",
             "TypedVaultQueueNiTrace.compiled_vault_queue_ni",
             "TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout",
             "TypedVaultQueueStory.compiled_lp_a_exit_liveness"]:
    _prior = [r for r in R if r[0] == V + _old]
    _o, _news, _v, _r = _prior[-1]
    add(_old, _news, "EQUIVALENT", _n857 + " || history: " + _v + ": " + _r)
_old = "TypedVaultLpCompiledWitness.witness_vaultSetMatcherCpi_headline"
_prior = [r for r in R if r[0] == V + _old]
_o, _news, _v, _r = _prior[-1]
add(_old, ["AbstractVaultPackCompiled.witness_vaultSetMatcherCpi_headline"], _v,
    _r + " || 5ad2e70: moved to AbstractVaultPackCompiled; statement, ctx and every reachable definition identical")

# ---------------- 85709e4..aba5f68 (#176 Core share frame, OpenStep/AuthenticModule collapses, #198 follow-up) ----------------
_nabaL = ("aba5f68: replacement AbstractCoreLiqBridge.liq_commit_effect only GAINED a conjunct (every account is untouched or "
    "stays program/SPL-token owned) - hypotheses and all prior conclusions identical; STRONGER")
_nabaM = ("aba5f68: replacement AbstractCoreOp23.matcher_commit_effect only GAINED a conjunct (the matcher ctx account exists and "
    "is not program-owned) - hypotheses and all prior conclusions identical; STRONGER")
_nabaW = ("aba5f68: statement + ctx unchanged; changed deps OiLeRawMkt / LegWellFormed moved to AbstractCoreSpecDefs byte-identical, "
    "IsRetiredAcct / progMarketLegs bodies unchanged")
for _old, _n in [("TypedBufferShortfallAccounting.transaction_settlement_origin", _nabaL),
                 ("TypedBufferShortfallAccounting.CounterLiquidation.compiled_liquidation_charge_effect", _nabaL),
                 ("TypedBufferShortfallAccounting.CounterTrade.matcher_counter_frame", _nabaM),
                 ("TypedBufferShortfallAccounting.compiled_matcher_first_counter_frame", _nabaM),
                 ("TypedBufferShortfallAccounting.nonbankrupt_ops_never_charge_buffer", _nabaM),
                 ("TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory", _nabaW),
                 ("TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory", _nabaW),
                 ("TypedWindDownReachablePlan.reachable_winddown_composed_exit_from_genesis", _nabaW),
                 ("TypedWindDownGenesisFull.winddown_composed_exit_from_genesis_book", _nabaW),
                 ("TypedWindDownFlatClaimantWitness.witness_flat_claimant_winddown_resolve_claim", _nabaW)]:
    _prior = [r for r in R if r[0] == V + _old]
    _o, _news, _v, _r = _prior[-1]
    add(_old, _news, _v, _r + " || " + _n)

# ---------------- 11d265c (#171: TypedLiqMultiLeg* -> AbstractLiqMulti* leaves) ----------------
_n11d = ("11d265c: moved; statement + ctx identical. Changed deps checked mechanically: FeeTransferResources / TakeoverResources / "
    "MultiLegBreachLiqBundle have identical field lists (binder-group syntax only); MultiLegMode0Conditions and "
    "MultiLegMode1GeneralConditions now `extends MultiLegMode0Wire / MultiLegMode1Wire` and, flattened, have exactly the old field "
    "set (same names and types, order only); MultiLegMode0Post = MultiLegMode0WirePost h.toMultiLegMode0Wire whose body is the old "
    "body token-for-token; adlActiveM / creditDex / creditMkt differ only by `,` separators in record updates; route, kSideOf, "
    "legShortfallNat, portfolioEquityNat, portfolioMmNat, sumPosPnl identical. No new sorry/axiom/native_decide")
for _old, _new in [("TypedLiqSelected.liquidate_selected", None),
                   ("TypedLiqLiveSelected.liquidate_selected_live", None),
                   ("TypedLiqMultiLegComplete.multiLeg_equity_below_mm_liquidation_complete", "AbstractLiqMultiCompleteB.multiLeg_equity_below_mm_liquidation_complete"),
                   ("TypedLiqMultiLegComplete.multiLeg_mode0_constructive", "AbstractLiqMultiCompleteA.multiLeg_mode0_constructive"),
                   ("TypedLiqMultiLegExists.multiLeg_mode0_constructive", "AbstractLiqMultiCompleteA.multiLeg_mode0_constructive"),
                   ("TypedLiqMultiLegComplete.multiLeg_mode1_mtm_constructive", "AbstractLiqMultiCompleteB.multiLeg_mode1_mtm_constructive"),
                   ("TypedLiqMultiLegFinal.multiLeg_mode1_mtm_constructive", "AbstractLiqMultiFinalG.multiLeg_mode1_mtm_constructive"),
                   ("TypedLiqMultiLegCover.multiLeg_mode1_general_constructive", "AbstractLiqMultiCoverE.multiLeg_mode1_general_constructive")]:
    _prior = [r for r in R if r[0] == V + _old]
    _o, _news, _v, _r = _prior[-1]
    add(_old, [_new] if _new else _news, _v, _r + " || " + _n11d)

# ---------------- 11d265c..3a06f0e (ede7025 TypedReduceOnly* deleted; 2972f7a; 3a06f0e ResolveDebt tower) ----------------
_n3aE = ("3a06f0e: statement + ctx unchanged (or moved verbatim); changed deps checked: LockedPortfolio (let-hoist + Below now "
    "qualified AbstractLiqMode1ExistsB.Below, identical body), quotedReducingExecPrice / settledHdr / settledLeg (let inlining only), "
    "oracleMatcherCpiHandler (binder rename), QuoteHyps (binder grouping; identical field list), findLegIdx identical. "
    "No new sorry/axiom/native_decide over 11d265c..3a06f0e")
_n3aSub = ("ede7025 deleted TypedReduceOnly*; SUBSUMED by the pre-existing, more general Settled family (still compiled, "
    "dispatch/kernel level): arbitrary posPnl/entryK, post-ADL 0<oi<=raw, both modes and directions, any limitPrice, same "
    "sibling-leg frame and the SAME multiGate/LockedPortfolio paying-side premise the old multi-leg rows already assumed. "
    "Old premises map by hand (not a compiled corollary): settled entry + oi=raw make SettleFits collapse to SyncFits and "
    "remPosL/S = rem>0 (legCloseCap returns rawB when oi>=raw); MatcherQuoteRange = AdlQuoteRange at limitPrice=0")
_n3aW = ("WEAKER ede7025: TypedReduceOnlyOffMark deleted with no compiled replacement for its distinctive guarantee - compiled "
    "tradeCore/tradeNettedCore (and the matcher+Core compositions) close a reducing leg OFF-MARK 'even when pre-trade under-IM or "
    "below minMm' on a FULL close, deriving the paying-side requirePortfolioIm pass from otherFlat + singleIm + fitCapFull. The "
    "surviving Settled theorems (tradeCore_mode1_settled_exists, tradeNettedCore_settled_exists, dispatch_oracleAmm_reducing_"
    "settled_exists) instead ASSUME multiGateL/S (post-trade totalIm <= capital+lockedMm and LockedPortfolio for every "
    "intermediate state) for any off-mark fill; no in-tree lemma derives multiGate from the old full-close premises "
    "(grep: offMark_payingImStep / requirePortfolioIm_full_close_single_exists / requirePortfolioIm_of_payingGate gone; every "
    "multiGateL := is pass-through or fixture). The partial-close case was already gated (partialGate). Draft in REVIEW-3a06f0e.md")
_weak = {"TypedReduceOnlyOffMark.tradeCore_mode1_offMark_exists": "TypedOp23SettledTradeCore.tradeCore_mode1_settled_exists",
         "TypedReduceOnlyOffMark.tradeNettedCore_reducing_offMark_exists": "TypedOp23SettledNettedCore.tradeNettedCore_settled_exists",
         "TypedReduceOnlyOffMark.oracleAmm_and_tradeCore_reducing_offMark_exists": "TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists",
         "TypedReduceOnlyOffMark.oracleAmm_and_tradeNettedCore_reducing_offMark_exists": "TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists"}
_sub = {"TypedReduceOnlyMultiLegDispatch.dispatch_matcher_reducing_multi_exists": ["TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists"],
        "TypedReduceOnlyMultiLegDispatch.tradeNettedCore_reducing_multi_exists": ["TypedOp23SettledNettedCore.tradeNettedCore_settled_exists"],
        "TypedReduceOnlyOffMark.legCloseCapU64_noAdl_ok": ["AbstractExactCoreSpecTradeNettedSteps.legCloseCapU64_exact"],
        "TypedReduceOnlyForward.trader_reducing_close_forward_core_and_matcher": ["TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists", "AbstractReduceOnlyGuard.oracleAmmQuoteBody_reducing_price_exists"]}
_mv = {"TypedOp23CloseLongCor.dispatch_oracleAmm_close_long_mode1_adl_exists": "AbstractTradeLiqDispatch.dispatch_oracleAmm_close_long_mode1_adl_exists",
       "TypedOp23CloseShortCor.dispatch_oracleAmm_close_short_mode4_exists": "AbstractOp23CloseShortCor.dispatch_oracleAmm_close_short_mode4_exists",
       "TypedWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain": "AbstractWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain",
       "TypedWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain": "AbstractWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain",
       "TypedWinnerFrontedMultiLegDirectChain.winner_fronted_multiLeg_op23_op7_direct_chain": "AbstractWinnerFrontedDirectChain.winner_fronted_multiLeg_op23_op7_direct_chain"}
for _old in ['TypedOp23BatchDispatch.dispatch_op23_reducing_batch_exists', 'TypedOp23CloseLongCor.dispatch_oracleAmm_close_long_mode1_adl_exists', 'TypedOp23CloseShortCor.dispatch_oracleAmm_close_short_mode4_exists', 'TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_entry_exists', 'TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_exists', 'TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeLong_mode4_exists', 'TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeShort_mode4_exists', 'TypedOp23LpGrowWitnessAmm.gRunMode4Entry', 'TypedOp23OracleAmmDispatch.dispatch_oracleAmm_reducing_adl_exists', 'TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_exists', 'TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_of_cpiReady', 'TypedOp23SettledCloseLongCor.dispatch_oracleAmm_close_long_mode1_settled_exists', 'TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists', 'TypedReduceOnlyForward.trader_reducing_close_forward_core_and_matcher', 'TypedReduceOnlyMultiLegDispatch.dispatch_matcher_reducing_multi_exists', 'TypedReduceOnlyMultiLegDispatch.tradeNettedCore_reducing_multi_exists', 'TypedReduceOnlyOffMark.legCloseCapU64_noAdl_ok', 'TypedReduceOnlyOffMark.oracleAmm_and_tradeCore_reducing_offMark_exists', 'TypedReduceOnlyOffMark.oracleAmm_and_tradeNettedCore_reducing_offMark_exists', 'TypedReduceOnlyOffMark.tradeCore_mode1_offMark_exists', 'TypedReduceOnlyOffMark.tradeNettedCore_reducing_offMark_exists', 'TypedResolveWinnerClaimStep.compiled_claimResolved_payout_effect', 'TypedWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain', 'TypedWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain', 'TypedWinnerFrontedMultiLegDirectChain.winner_fronted_multiLeg_op23_op7_direct_chain', 'TypedWinnerFrontedMultiLegOp23.op23_oracleAmm_close_both_sides_commit_step', 'TypedWinnerFrontedMultiLegOp23Core.op23_dispatch_both_sides']:
    _prior = [r for r in R if r[0] == V + _old]
    _pr = _prior[-1] if _prior else None
    _hist = (" || history: " + _pr[2] + ": " + _pr[3]) if _pr else ""
    if _old in _weak:
        add(_old, [_weak[_old]], "WEAKER", _n3aW + _hist)
    elif _old in _sub:
        add(_old, _sub[_old], "SUBSUMED-HELPER" if _old.endswith("noAdl_ok") else "EQUIVALENT", _n3aSub + _hist)
    elif _old in _mv:
        add(_old, [_mv[_old]], _pr[2] if _pr else "EQUIVALENT", ((_pr[3] + " || ") if _pr else "") + _n3aE)
    elif _pr:
        add(_old, _pr[1], _pr[2], _pr[3] + " || " + _n3aE)
    else:
        add(_old, [_old], "EQUIVALENT", _n3aE)

# ---------------- fc04153 (#171: TypedRewardDb* -> AbstractRewardDb* leaves) ----------------
add("TypedRewardDbOp1Tail.startEpochTail_tight", ["AbstractRewardDbOp1.startEpochTail_tight_any"], "SUBSUMED-HELPER",
    "fc04153: old theorem was literally `startEpochTail_tight_any` at pulled = 0 (proof = that term); _any moved to "
    "AbstractRewardDbOp1 with identical statement (ctx gains only `set_option autoImplicit false`) and covers every pulled amount")
add("TypedRewardDbOp4Dust.dustStep_spec", ["AbstractRewardDbOp4Close.closeThen_spec"], "SUBSUMED-HELPER",
    "fc04153: internal step lemma of closeThen (its only caller was closeThen_spec). The surviving compiled "
    "AbstractRewardDbOp4Close.closeThen_spec concludes ClosePost, whose body is exactly the old dustStep_spec conclusion "
    "(receipt CLOSED, claimedBids += bidAmt, claimedQuote += payout + dust, pendingClaims + payout + dust = old, "
    "rolloverQuote += dust, frame outside CloseFootprint) for the whole closeThen; no reward-claim/payout guarantee lost")

# ---------------- 072894a (#199 fix: constructive off-mark matcher/Core execution restored) ----------------
_n072 = ("072894a (#199 FIXED): restored under the same name with statement and section ctx IDENTICAL to 11d265c "
    "(pairdiff: no S/C lines); the hypothesis bundles (OffMarkHyps / Mode1OffMarkHyps / NettedOffMarkHyps / MatcherPreCoreHyps) "
    "are byte-identical, and the only changed reachable defs are settledHdr/settledLeg (let-inlining), QuoteHyps (binder "
    "grouping), LockedPortfolio (let-hoist, same Below), oracleMatcherCpiHandler (binder rename). The paying-side "
    "requirePortfolioIm pass is again DERIVED from otherFlat + singleIm + fitCapFull (offMark_payingImStep, "
    "requirePortfolioIm_full_close_single_exists, requirePortfolioIm_of_payingGate restored in AbstractReduceOnlyPayingIm). "
    "Imported by Percolator.lean; no new sorry/axiom/native_decide")
for _old, _new in [("TypedReduceOnlyOffMark.tradeCore_mode1_offMark_exists", "AbstractReduceOnlyOffMark.tradeCore_mode1_offMark_exists"),
                   ("TypedReduceOnlyOffMark.oracleAmm_and_tradeCore_reducing_offMark_exists", "AbstractReduceOnlyOffMark.oracleAmm_and_tradeCore_reducing_offMark_exists"),
                   ("TypedReduceOnlyOffMark.tradeNettedCore_reducing_offMark_exists", "AbstractReduceOnlyNettedOffMark.tradeNettedCore_reducing_offMark_exists"),
                   ("TypedReduceOnlyOffMark.oracleAmm_and_tradeNettedCore_reducing_offMark_exists", "AbstractReduceOnlyNettedOffMark.oracleAmm_and_tradeNettedCore_reducing_offMark_exists"),
                   ("TypedReduceOnlyMultiLegDispatch.dispatch_matcher_reducing_multi_exists", "AbstractReduceOnlyDispatch.dispatch_matcher_reducing_multi_exists"),
                   ("TypedReduceOnlyMultiLegDispatch.tradeNettedCore_reducing_multi_exists", "AbstractReduceOnlyMultiCore.tradeNettedCore_reducing_multi_exists")]:
    _prior = [r for r in R if r[0] == V + _old]
    _hist = (" || history: " + _prior[-1][2] + ": " + _prior[-1][3]) if _prior else ""
    add(_old, [_new], "EQUIVALENT", _n072 + _hist)

# ---------------- 072894a..923371e (85e9b1d hoist fix; 371930a/923371e AbstractExactVaultSpec keystone) ----------------
_n923G = ("85e9b1d: statement + ctx unchanged. progMarketLegs / IsRetiredAcct / LegWellFormed / mc bodies identical "
    "(the earlier GONE marks were resolution after the import-cycle hoist); `mk` is the lambda binder in "
    "`fun mk => progMarketLegs w.progId mk cN pKeys`, previously mis-resolved by short name to the deleted "
    "AbstractMarketSumsTransport.mk - not a real dependency")
_n923V = ("371930a: CoreDepositInputs / LinkedCoreDepositInputs only regroup binders (identical field lists). "
    "dispatch_spot_no_dilution / handleDepositVault_spot_no_dilution now state their conclusion through the local term macro "
    "`depositNoDilution%`; expanding it with the theorem's own binder names gives the old conclusion token-for-token "
    "(modulo dot-notation `x.f` vs `T.f x` and parentheses): exact share mint, no-dilution inequalities, capital += amount")
for _old in ['TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory', 'TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory', 'TypedVaultDepositNavPost.dispatch_spot_no_dilution_final_nav', 'TypedVaultDepositNoDilution.dispatch_spot_no_dilution', 'TypedVaultDepositNoDilution.handleDepositVault_spot_no_dilution', 'TypedVaultQueueNiTrace.compiled_vault_queue_ni']:
    _prior = [r for r in R if r[0] == V + _old]
    _n = _n923G if "marketDebtHistory" in _old else _n923V
    if _prior:
        _o, _news, _v, _r = _prior[-1]
        add(_old, _news, _v, _r + " || " + _n)
    else:
        add(_old, [_old], "EQUIVALENT", _n)

# ---------------- 923371e..dee0aba (44f8fa9 TypedWindDown* -> AbstractWindDown*; dee0aba TypedCoreLive* -> AbstractCoreLive*) ----------------
_ndee = ("dee0aba/44f8fa9: moved; statement identical, or identical after binders were hoisted into section `variable`s "
    "(ins_buf_laws: same binders in the same order, hypotheses bounds/policy/hNe22 kept via `include`). "
    "op13_clearDeadLeg_losing_constructive is now declared through the `losing_op13_theorem` command macro; expanding it "
    "(shared hypothesis telescope + conclusion, no ext binders) gives the old statement token-for-token. Changed deps are "
    "visibility/qualification only: MarketInsBufEq, w3* fixture defs private -> public with identical bodies, NPost now "
    "`_root_`-qualified with identical body, Quad identical fields; solvent*, losingCleared*, trailMetas, SiblingFresh, "
    "TrailMktInfo identical; dropped ctx entries are unused variables / local tactic macros. No new sorry/axiom/native_decide; "
    "program source unchanged")
_mv = {"TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws": "AbstractCoreLiveOps.compiled_core_liveOps_discharge_ins_buf_laws",
       "TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws": "AbstractCoreLiveInsBuf.compiled_withdrawInsurance_ins_buf_laws",
       "TypedBufferShortfallAccounting.CounterTrade.FinancialEffect.of_fields": "AbstractCoreLiveClaim.FinancialEffect.of_fields"}
for _old in ['TypedBufferShortfallAccounting.CounterLiquidation.adl_step', 'TypedBufferShortfallAccounting.CounterLiquidation.mode0_effect', 'TypedBufferShortfallAccounting.CounterLiquidation.mode1_effect', 'TypedBufferShortfallAccounting.CounterLiquidation.prop_step', 'TypedBufferShortfallAccounting.CounterTrade.FinancialEffect.of_fields', "TypedBufferShortfallAccounting.CounterTrade.op23_setup'", 'TypedBufferShortfallAccounting.CounterTrade.owned_quad', 'TypedBufferShortfallAccounting.CounterTrade.owned_valid', 'TypedBufferShortfallAccounting.CounterTrade.qf_cond', 'TypedBufferShortfallAccounting.CounterTrade.trade_md', 'TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws', 'TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws', 'TypedWindDownClearClaim.winddown_drain_resolve_same_claimants', 'TypedWindDownFlatClaimantWitness.witness_flat_claimant_winddown_resolve_claim', 'TypedWindDownLosingComplete.winddown_three_leg_mixed_sibling_witness', 'TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive', 'TypedWindDownReachablePlan.reachable_winddown_composed_exit_from_genesis', 'TypedWindDownTrace.op13_clearDeadLeg_constructive']:
    _prior = [r for r in R if r[0] == V + _old]
    if _old in ("TypedBufferShortfallAccounting.CounterLiquidation.adl_step", "TypedBufferShortfallAccounting.CounterLiquidation.prop_step"):
        add(_old, ["TypedLiqId.mode0_badDebt", "TypedLiqId.mode1_badDebt"], "SUBSUMED-HELPER",
            "dee0aba: helper lemma moved to AbstractCoreLiveLiqEffects with identical statement text; the new section "
            "`include accounts pf hnd hPol hi room cert capital lockedMm hMP hLe hVM run` adds the liquidation-run context as "
            "hypotheses (helper-level only). Same treatment as the sibling CounterLiquidation.mode0_effect/mode1_effect rows: "
            "the user-facing compiled bad-debt effects TypedLiqId.mode0_badDebt / mode1_badDebt keep their pinned fingerprints")
        continue
    if _old == "TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive":
        _new = []  # declared via the `losing_op13_theorem` command macro: the checker cannot index it (re-verify by macro expansion)
    elif _old in _mv:
        _new = [_mv[_old]]
    elif _prior:
        _new = _prior[-1][1]
    else:
        _new = [_old]
    if _prior:
        add(_old, _new, _prior[-1][2], _prior[-1][3] + " || " + _ndee)
    else:
        add(_old, _new, "EQUIVALENT", _ndee)

# ---------------- f98e14a..759e546 (TypedVaultWithdraw* -> AbstractVaultWithdraw*; TypedIncClaim* -> AbstractIncClaim*) ----------------
_n759 = ("759e546: statement + ctx identical modulo module qualifiers TypedVaultWithdraw{Exists,Full,Final,Cpi} -> "
    "AbstractVaultWithdraw{Exists,Full,Final,Cpi} (Accs, WithdrawSafety, WithdrawPost(Full), payoutOfFull, CpiFoot, ReqPost, "
    "hwCpi, TrailCursors, trailStartOf - all with byte-identical bodies under strip_ns). Changed deps only lose `private` "
    "(ActiveSpotCore, terminalWithdrawalAccs/Fixture/Post, withdrawalFixture: bodies identical). Payout <= spot equity / NAV, "
    "exact payout equations, wind-down exit without live feed and core-op7 linkage therefore unchanged. No new "
    "sorry/axiom/native_decide; program source unchanged")
_mv = {"TypedVaultQueueStory.compiled_lp_a_exit_liveness": "AbstractVaultQueueLiveStory.compiled_lp_a_exit_liveness",
       "TypedVaultDepositNavPost.dispatch_spot_no_dilution_final_nav": "AbstractVaultDeposit.dispatch_spot_no_dilution_final_nav",
       "TypedVaultWithdrawSpotSafety.flat_withdraw_safety": "AbstractVaultWithdrawSpotSafety.flat_withdraw_safety",
       "TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7": "AbstractVaultOpenCompose.handleWithdrawVault_open_lp_of_core_op7",
       "TypedVaultWithdrawSpotSafety.handleWithdrawVault_winddown_without_live_feed_exists": "AbstractVaultWithdrawSpotSafety.handleWithdrawVault_winddown_without_live_feed_exists",
       "TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7": "AbstractVaultOpenCompose.vault_withdraw_open_lp_of_core_op7",
       "TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi": "AbstractVaultPackOpenWdPre.open_wd_dispatch_to_pre_cpi"}
for _old in ['TypedCancelRequeue.vault_cancel_request_exists', 'TypedVaultCpiDischarge.handleWithdrawVault_end_to_end', 'TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end', 'TypedVaultDepositNavPost.dispatch_spot_no_dilution_final_nav', 'TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi', 'TypedVaultLpStepProof.step_vaultWithdrawCpi_ni', 'TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7', 'TypedVaultQueueStory.compiled_lp_a_exit_liveness', 'TypedVaultWithdrawSpotSafety.checked_live_spot_equity_equals_nav', 'TypedVaultWithdrawSpotSafety.flat_withdraw_safety', 'TypedVaultWithdrawSpotSafety.handleWithdrawVault_flat_trailing_exists', 'TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity', 'TypedVaultWithdrawSpotSafety.handleWithdrawVault_winddown_without_live_feed_exists', 'TypedVaultWithdrawSpotSafety.mid_ramp_withdrawal_rejection_witness', 'TypedVaultWithdrawSpotSafety.resolved_zero_feed_withdrawal_witness']:
    _prior = [r for r in R if r[0] == V + _old]
    _pr = _prior[-1] if _prior else None
    if _old == "TypedVaultWithdrawSpotSafety.handleWithdrawVault_flat_trailing_exists":
        add(_old, ["AbstractVaultWithdrawFull.handleWithdrawVault_full_exists"], "SUBSUMED-HELPER",
            "759e546: deleted alias - at f98e14a it was literally `type_of% @TypedVaultWithdrawFull.handleWithdrawVault_full_exists := "
            "@...handleWithdrawVault_full_exists`; the full constructor survives (statement identical modulo module qualifier) and "
            "flat_withdraw_safety (the flat 11+k feed-free safety contract) moved to AbstractVaultWithdrawSpotSafety unchanged"
            + ((" || history: " + _pr[2] + ": " + _pr[3]) if _pr else ""))
        continue
    _new = [_mv[_old]] if _old in _mv else (_pr[1] if _pr else [_old])
    if _pr:
        add(_old, _new, _pr[2], _pr[3] + " || " + _n759)
    else:
        add(_old, _new, "EQUIVALENT", _n759)

# ---------------- 90f07b4 (#171: TypedVaultLp* -> AbstractVaultLp*) ----------------
add("TypedVaultLpTakeoverCert.feeBlock_frame_and_room", ["TypedVaultLpTakeoverCore.core_liquidate_takeover_keeper_delta"], "SUBSUMED-HELPER",
    "90f07b4: internal fee-stage frame/stack-room lemma of the takeover proof (its only caller was "
    "TypedVaultLpTakeoverCore.core_liquidate_takeover_keeper_delta); deleted in the AbstractVaultLp* collapse, the consumer "
    "now uses AbstractVaultLpMode1Pres.feeBlock_foreign_keep over the same hypothesis set. The user-facing compiled takeover "
    "theorem core_liquidate_takeover_keeper_delta (moved to AbstractVaultLpTakeoverCore) keeps its pinned fingerprint")
_prior = [r for r in R if r[0] == V + "TypedVaultLpNavMath.queued_payout_le_live"]
add("TypedVaultLpNavMath.queued_payout_le_live", ["AbstractVaultWithdrawPricing.queued_payout_le_live"], "EQUIVALENT",
    "90f07b4: TypedVaultLpNavMath copy deleted; AbstractVaultWithdrawPricing.queued_payout_le_live has the same hypothesis "
    "(run : pvQueuedPayout rData delay burn live slot s = .ok payout t, binders renamed burnSh->burn, livePayout->live, "
    "curSlot->slot) and concludes `payout <= live` on UInt64, equivalent to the old `payout.toNat <= livePayout.toNat` "
    "(UInt64.le_iff_toNat_le)" + ((" || history: " + _prior[-1][2] + ": " + _prior[-1][3]) if _prior else ""))

# ---------------- c93efc3 (#171: TypedOp23Settled* -> AbstractOp23Settled*) ----------------
_nc93B = ("c93efc3: moved to AbstractOp23SettledBatch; hypotheses identical, conclusion now written through local term macros "
    "`batchOuts%%`/`stepOut%%`; expanding them gives the old conclusion token-for-token (final Dex/taker/LP headers = batchFold, "
    "per-offer read/validate/write/dispatchOfferCore run and exact SettledTradeOutcome), modulo whitespace inside anonymous "
    "constructors")
_nc93C = ("c93efc3: now declared via the `close_cor_settled_theorem` command macro (AbstractOp23SettledOracleAmmDispatch, "
    "hygiene off) with args md=1 dir=1 pL=f.takerData pS=f.lpData core=(tradeCore f.dData mCore f.takerData f.lpData); the "
    "expansion equals the old statement token-for-token (same matcher/CPI/window premises, SettledMatcherPreCoreHyps, "
    "Core.dispatch + Core.entrypoint + exact SettledTradeOutcome). Macro-declared: checker cannot fingerprint it; re-verify by "
    "expansion (scratchpad closecor.py)")
for _old, _new, _n in [("TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_exists", ["AbstractOp23SettledBatch.dispatch_op23_reducing_batch_settled_exists"], _nc93B),
                       ("TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_of_cpiReady", ["AbstractOp23SettledBatch.dispatch_op23_reducing_batch_settled_of_cpiReady"], _nc93B),
                       ("TypedOp23SettledCloseLongCor.dispatch_oracleAmm_close_long_mode1_settled_exists", [], _nc93C)]:
    _prior = [r for r in R if r[0] == V + _old]
    if _prior:
        add(_old, _new, _prior[-1][2], _prior[-1][3] + " || " + _n)
    else:
        add(_old, _new, "EQUIVALENT", _n)

# ---------------- 4daf555 (#171: TypedShareLedger* -> AbstractShareLedger*) ----------------
_n4da = ("4daf555: moved to AbstractShareLedgerVaultTrace; statement identical modulo the module qualifier of the trace relation "
    "(TypedShareLedgerVaultWithdrawFinal -> AbstractShareLedgerVaultWithdrawFinal.VaultCompiledTraceNoSelf). The step relation "
    "(AbstractShareLedgerVaultWithdrawFinalC.VaultCompiledStepNoSelf) is byte-identical to the 85709e4 one: execute admits EVERY "
    "vault opcode (no noSettle, no 10 <= op), and vault_compiled_step_preserves still proves Op 9 by "
    "vault_compiled_settle_preserves (#198 intact). VaultShareLedgerInv / VaultDeadEvolution / vaultPendingSum identical")
for _old, _new in [("TypedShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger", "AbstractShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger"),
                   ("TypedShareLedgerVaultTrace.vault_compiled_trace_bootstrapped_dead_immutable", "AbstractShareLedgerVaultTrace.vault_compiled_trace_bootstrapped_dead_immutable")]:
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, [_new], _prior[-1][2] if _prior else "EQUIVALENT", ((_prior[-1][3] + " || ") if _prior else "") + _n4da)

# ---------------- 3b4ebc9 (#171: TypedBufDelayed* + TypedGovUnlock* -> Abstract leaves) ----------------
_n3b4 = ("3b4ebc9: fixture step lemma of the buffer-pool delayed-exit witness over the concrete BufWdInputs bundle "
    "(its only callers were TypedBufDelayedExitWdEnd / TypedBufDelayedExitWitness / ...WitnessStepB). The collapse folds it into "
    "AbstractBufDelayedWdHyps (e2e_of_checks, bob_endToEndHyps); the user-facing compiled buffer-pool exit theorems "
    "buf_delayed_exit_end_to_end, buf_delayed_exit_multi_user_witness and buf_delayed_exit_from_genesis_other_users keep their "
    "pinned fingerprints (exact payout wdPayNat = pay carried by the witness). No new sorry/axiom/native_decide")
for _old in ["TypedBufDelayedExitWdCore.bufWd_coreCpi", "TypedBufDelayedExitWdEnd.bufWd_endToEnd"]:
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, ["TypedBufDelayedExitWitness.buf_delayed_exit_multi_user_witness", "TypedBufDelayedExitEndToEnd.buf_delayed_exit_end_to_end"],
        "SUBSUMED-HELPER", _n3b4 + ((" || history: " + _prior[-1][2] + ": " + _prior[-1][3]) if _prior else ""))

# ---------------- 34bf7f6 (#171: TypedLiqForwardHelpers -> AbstractLiqForwardHelpers*) ----------------
_prior = [r for r in R if r[0] == V + "TypedLiqForwardHelpers.settleAndRefreshLeg_exists"]
add("TypedLiqForwardHelpers.settleAndRefreshLeg_exists", ["AbstractLiqForwardHelpers.settleAndRefreshLeg_exists"],
    _prior[-1][2] if _prior else "EQUIVALENT",
    ((_prior[-1][3] + " || ") if _prior else "") +
    "34bf7f6: moved to AbstractLiqForwardHelpersB; statement text identical and closure unchanged. The 6 dropped local notations "
    "(oiOf, basisOf, dustOf, reqOf, notionalOf, adjusted) do not occur in the statement; the new section "
    "`variable {d m p lp : Ptr} {s0 s t : SvmState} ...` adds nothing because every name in the statement is bound by its own "
    "binders (unreferenced section variables are not included)")

# ---------------- 9d04fcd..d4fd1bd (Token2022Vault/CorePool, TradeOpen/Gov/CoreNi, CoreCpi/VaultCpi discharge, Incentives/Insurance specs collapses) ----------------
_nd4f = ("d4fd1bd: insurance/buffer exit cone re-housed (AbstractInsuranceSpecs*, AbstractCoreCpi*, AbstractPoolDelayedExitGenesis, ...). "
    "Statement text identical, or identical after (a) binders hoisted into section `variable`s with the same order and the same "
    "hypotheses `include`d (handleWith*_end_to_end, core_dispatch_withdrawCollateral, withdrawK marketId), (b) local term macros: "
    "insAccounts%/cursorChain%/poolChecks% moved from local to scoped with byte-identical bodies, paidPost(...) expands to the old "
    "exact-payment conclusion (capital/totalCapital/vaultBalance -= amount, SPL vault -= amount, dest += amount, frame, baseline), "
    "and `type_of% (withdrawK_marketId_run ...).1` is exactly the old live-matching-marketId conclusion. Dropped section "
    "`include hSpLo hSpHi hK h` can only remove hypotheses. Reachable program defs (handleWithdraw(K), exitCapLimit, "
    "commitExitQueue, cpiWithdrawInsurance, EVT/TAG/MAGIC consts, checkInsPool, PDA seed writers) have identical text (fingerprint "
    "moved by name resolution only); EndToEndPoolHyps identical fields; pvAccounts/pvAccs/pvIx/recInitShares private->public "
    "identical. Exact payout, exit-cap SPL credit, delay/timer gates, slippage minPayout, genesis reachability and CPI discharge "
    "therefore unchanged. Token-2022 (#180) and governance rows unflagged. No new sorry/axiom/native_decide; program source unchanged")
_mv = {"TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot": "AbstractInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot",
       "TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer": "AbstractInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer",
       "TypedCoreCpiDischarge.core_dispatch_withdrawCollateral": "AbstractCoreCpiDischarge.core_dispatch_withdrawCollateral",
       "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end": "AbstractCoreCpiDischarge.handleWithdrawBuffer_end_to_end",
       "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end": "AbstractCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
       "TypedCoreCpiDischarge.handleWithdrawK_end_to_end": "AbstractCoreCpiDischarge.handleWithdrawK_end_to_end",
       "TypedCoreCpiDischarge.handleWithdraw_end_to_end": "AbstractCoreCpiDischarge.handleWithdraw_end_to_end",
       "TypedInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId": "AbstractInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId"}
for _old in ['TypedAgavePoolHistoryProjection.agaveTrace_general_pool_nav', 'TypedBufDelayedExitEndToEnd.buf_delayed_exit_end_to_end', 'TypedBufDelayedExitGenesis.buf_delayed_exit_from_genesis_other_users', 'TypedBufDelayedExitWdCore.bufWd_coreCpi', 'TypedBufDelayedExitWdEnd.bufWd_endToEnd', 'TypedBufferMintExact.compiled_bufferDeposit_pricing_and_cpi', 'TypedCoreCpiDischarge.core_dispatch_withdrawCollateral', 'TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end', 'TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end', 'TypedCoreCpiDischarge.handleWithdrawK_end_to_end', 'TypedCoreCpiDischarge.handleWithdraw_end_to_end', 'TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws', 'TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws', 'TypedCorePoolNavComplete.compiled_bufferDeposit_fair', 'TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws', 'TypedGenesisNonFlatExits.ins_delayed_request_and_withdraw_from_genesis', 'TypedIncentivesSpecs.incentives_claimEpoch_strictly_bounded', 'TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end', 'TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end', 'TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end', 'TypedInsDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users', 'TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_pay_lift', 'TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_settlement', 'TypedInsResolvedExitEndToEnd.ins_resolved_delayed_exit_end_to_end', 'TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis', 'TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot', 'TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer', 'TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace', 'TypedInsuranceSpecs.compiled_buffer_pool_withdraw_cpi_op25', 'TypedInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot', 'TypedInsuranceSpecs.compiled_deposit_binds_marketId', 'TypedInsuranceSpecs.compiled_deposit_minShares_and_latest_startSlot', 'TypedInsuranceSpecs.compiled_deposit_pricing_and_cpi', 'TypedInsuranceSpecs.compiled_insDeposit_refines_insPoolStep', 'TypedInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep', 'TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId', 'TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer', 'TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay', 'TypedInsuranceSpecs.compiled_withdraw_consumes_pending', 'TypedInsuranceSpecs.compiled_withdraw_exact_payout', 'TypedInsuranceSpecs.compiled_withdraw_timer_gate', 'TypedInsuranceSpecs.depositSpec_of_run', 'TypedInsuranceSpecs.insuranceModule_depositK_rejects_truncated_minShares', 'TypedInsuranceSpecs.insuranceModule_deposit_enforces_ix_len', 'TypedInsuranceSpecs.insuranceModule_initPool_enforces_rent_floor_168', 'TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap', 'TypedInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId', 'TypedInsuranceSpecs.withdraw_cash_only_preserves_both', 'TypedInsuranceSpecs.withdraw_exact_payout_nonzero', 'TypedModuleMathAndIns.mktInsStepLaw_of_repayRecord', 'TypedVaultCpiDischarge.pv_coreFacts_offCurve', 'TypedVaultCpiDischarge.pv_coreFacts_pda', 'TypedVaultCpiDischarge.vault_withdraw_end_to_end_witness']:
    _prior = [r for r in R if r[0] == V + _old]
    _pr = _prior[-1] if _prior else None
    _new = [_mv[_old]] if _old in _mv else (_pr[1] if _pr else [_old])
    _ren = {"TypedInsuranceSpecs.": "AbstractInsuranceSpecs.", "TypedCoreCpiDischarge.": "AbstractCoreCpiDischarge.",
            "TypedInsSlippageAndNoSat.": "AbstractInsSlippageAndNoSat.", "TypedIncentivesSpecs.": "AbstractIncentivesSpecs."}
    _new = [next((n.replace(a, b) for a, b in _ren.items() if n.split("@")[0].replace(V, "").startswith(a)), n) for n in _new]
    if _pr:
        add(_old, _new, _pr[2], _pr[3] + " || " + _nd4f)
    else:
        add(_old, _new, "EQUIVALENT", _nd4f)

# ---------------- ea463ba (#171: TypedKernelSpecs + TypedWithdrawOpenMultiLeg + TypedInsWithdraw{Exists,Payment} -> Abstract*) ----------------
_nea4 = ("ea463ba: fan-out from the TypedKernelSpecs split - the only changed reachable defs are minU, MktPnlSolvent, bucketSum, "
    "Ctx, Wall, all moved with identical text (Ctx identical field list). Kernel spec statements (settleAndRefreshLeg_spec, "
    "settleFirewallLoss_spec, syncLegMargins_spec) keep identical text; their contexts only drop hygiene toggles and the local "
    "notations creditedMkt%/frontedMkt%/WriteOffOut%, none of which occur in those statements. handleWithdrawK_payment_exists "
    "(insurance withdraw payment) moved to AbstractInsWithdrawPayment with its binders hoisted to section variables in the same "
    "order. All other rows: statement + ctx unchanged. No new sorry/axiom/native_decide; program source unchanged")
_ren = {"TypedInsWithdrawPayment.": "AbstractInsWithdrawPayment.", "TypedInsWithdrawExists.": "AbstractInsWithdrawExists.",
        "TypedWithdrawOpenMultiLeg.": "AbstractWithdrawOpenMultiLeg."}
for _old in ['Percolator.Core.Kernels.Specs.settleAndRefreshLeg_spec', 'Percolator.Core.Kernels.Specs.syncLegMargins_spec', 'TypedBufferShortfallAccounting.compiled_firewall_sibling_frame', 'TypedBufferShortfallAccounting.liq_prefix_state_with_mode', 'TypedCoreExactRules.adlActive_winddown_iff_adl_guard', 'TypedCoreExactRules.handleLiquidate_active_preserves_adl_min_or_winddown', 'TypedCoreExactRules.handleLiquidate_trigger_and_exact_fee', 'TypedCoreExactRules.mode0_winddown_iff_adl_guard', 'TypedCoreExactRules.op12_anti_selective_sibling_fresh', 'TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonlosing', 'TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonzero_oi', 'TypedGeneralLiveness.op17_claimResolved_final_sweep', 'TypedGeneralLiveness.op7_withdraw_open_leg_stale_oracle', 'TypedGenesisNonFlatExits.op7_withdraw_open_multiLeg_from_genesis', 'TypedInsWithdrawPayment.handleWithdrawK_payment_exists', 'TypedLiqBankruptcyFee.mode0_handleLiquidate_zero_fee', 'TypedLiqForwardHelpers.settleAndRefreshLeg_exists', 'TypedLiqLiveSelected.liquidate_selected_live', 'TypedLiqLiveWitness.live_stored_healthy_witness', 'TypedLiqMode1Chain.undercollateralized_portfolio_admits_liquidation', 'TypedLiqMode1Dispatch.core_dispatch_liquidate_mode1_exact', 'TypedLiqMode1Headline.handleLiquidate_mode1_exact', 'TypedLiqMultiLegComplete.CoverageWitness.complete_theorem_instantiation_witness', 'TypedLiqMultiLegComplete.multiLeg_equity_below_mm_liquidation_complete', 'TypedLiqMultiLegComplete.multiLeg_mode0_constructive', 'TypedLiqMultiLegComplete.multiLeg_mode1_mtm_constructive', 'TypedLiqMultiLegCover.multiLeg_mode1_general_constructive', 'TypedLiqMultiLegExists.multiLeg_mode0_constructive', 'TypedLiqMultiLegFinal.multiLeg_mode1_mtm_constructive', 'TypedLiqNoLoop.handleLiquidate_partial_second_errors_of_post', 'TypedLiqPartialRem.handleLiquidate_partial_post_healthy', 'TypedLiqPhases.liqPostFresh_split', 'TypedLiqSameMktMath.adlDust_jump_boundary', 'TypedLiqSameMktNoLoop.handleLiquidate_partial_after_mixed_mkts_errors', 'TypedLiqSelected.liquidate_selected', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_freeCap_plus_lockedMm', 'TypedLiquidationExists.bankrupt_or_dead_portfolio_admits_unsigned_liquidation', 'TypedLiquidationExists.liquidate_mode0_constructive', 'TypedLiveRefresh.dispatch_refreshLeg_active_exists', 'TypedLiveRefresh.settle_live_nonbankrupt_exists', 'TypedLiveWinnerSeq.permissionless_live_realize_flat_winner_exact_seq', 'TypedMultiMarketOutageExit.multiMarket_withdraw_stale_sibling_ok', 'TypedMultiMarketOutageExit.op10_refreshLeg_constructive', 'TypedOp23BatchDispatch.dispatch_op23_reducing_batch_exists', 'TypedOp23CloseLongCor.dispatch_oracleAmm_close_long_mode1_adl_exists', 'TypedOp23CloseShortCor.dispatch_oracleAmm_close_short_mode4_exists', 'TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_entry_exists', 'TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_exists', 'TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeLong_mode4_exists', 'TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeShort_mode4_exists', 'TypedOp23LpGrowWitnessAmm.gRunMode4Entry', 'TypedOp23OracleAmmDispatch.dispatch_oracleAmm_reducing_adl_exists', 'TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_exists', 'TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_of_cpiReady', 'TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists', 'TypedOpenOwnerScopedHistory.open_owner_scoped_history_delta', 'TypedOpenStepLiqTx.handleLiquidate_step_equity', 'TypedOutageExit.constructive_outage_exit_two_portfolio_full', 'TypedReduceOnlyForward.trader_reducing_close_forward_core_and_matcher', 'TypedReduceOnlyMultiLegDispatch.dispatch_matcher_reducing_multi_exists', 'TypedReduceOnlyMultiLegDispatch.tradeNettedCore_reducing_multi_exists', 'TypedReduceOnlyOffMark.oracleAmm_and_tradeCore_reducing_offMark_exists', 'TypedReduceOnlyOffMark.oracleAmm_and_tradeNettedCore_reducing_offMark_exists', 'TypedReduceOnlyOffMark.tradeCore_mode1_offMark_exists', 'TypedReduceOnlyOffMark.tradeNettedCore_reducing_offMark_exists', 'TypedVaultLpHistory.vault_lp_delta_no_unpinned_matcher_fill', 'TypedVaultLpHistory.vault_lp_history_rule_bounded_ni', 'TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni', 'TypedVaultLpStepProof.step_vaultWithdrawCpi_ni', 'TypedVaultLpTakeoverCert.feeBlock_frame_and_room', 'TypedVaultLpTakeoverCore.core_liquidate_takeover_keeper_delta', 'TypedVaultOpenDelayedDischarge.handleWithdrawVault_delayed_of_core_op7', 'TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7', 'TypedVaultOpenDelayedDischarge.linked_core_op7_trail_exists', 'TypedVaultOpenDelayedDischarge.payContractTrail5x_of_core_op7', 'TypedVaultOpenDelayedDischarge.payContractTrail_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7', 'TypedVaultOpenDelayedFinal.open_delayed_fixture_core_facts', 'TypedVaultOpenDelayedWitness.requested_delayed_open_op7_incompatible', 'TypedVaultOpenTrailGeneral.vault_delayed_request_and_dispatch_general', 'TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general', 'TypedVaultQueueStory.compiled_lp_a_exit_liveness', 'TypedWindDownAndLiveness.op17_claimResolved_constructive', 'TypedWindDownClearClaim.winddown_drain_resolve_same_claimants', 'TypedWindDownFlatClaimantWitness.witness_flat_claimant_winddown_resolve_claim', 'TypedWindDownGenesisFull.winddown_composed_exit_from_genesis_book', 'TypedWindDownLosingComplete.drain_mixed_oi_zero', 'TypedWindDownLosingComplete.winddown_mixed_drain_resolve_claim', 'TypedWindDownLosingComplete.winddown_three_leg_mixed_sibling_witness', 'TypedWindDownLosingLeg.op10_refreshLeg_winddown_zero_shortfall_constructive', 'TypedWindDownLosingLeg.probe_and_clear_losing_step', 'TypedWindDownReachablePlan.reachable_winddown_composed_exit_from_genesis', 'TypedWindDownTrace.op13_clearDeadLeg_constructive', 'TypedWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain', 'TypedWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain', 'TypedWinnerFrontedMultiLegDirectChain.winner_fronted_multiLeg_op23_op7_direct_chain', 'TypedWinnerFrontedMultiLegOp23.op23_oracleAmm_close_both_sides_commit_step', 'TypedWinnerFrontedMultiLegOp23Core.op23_dispatch_both_sides', 'TypedWinnerFrontedMultiLegSetup.op7_multiLeg_step_from_realized', 'TypedWinnerFrontedMultiLegShortWitness.winner_fronted_multiLeg_short_partial_withdraw_witness', 'TypedWinnerFrontedMultiLegWitness.winner_fronted_multiLeg_long_partial_withdraw_witness', 'TypedWinnerFrontedWitness.winner_fronted_op23_op10_op7_concrete_witness', 'TypedWinnerPayoutChain.winner_open_close_realise_withdraw_exact_payout', 'TypedWithdrawOpenMultiLeg.op7_withdraw_open_multiLeg_live_constructive']:
    _prior = [r for r in R if r[0] == V + _old]
    _pr = _prior[-1] if _prior else None
    _new = _pr[1] if _pr else [_old]
    _new = [next((n.replace(a, b) for a, b in _ren.items() if n.split("@")[0].replace(V, "").startswith(a)), n) for n in _new]
    if _pr:
        add(_old, _new, _pr[2], _pr[3] + " || " + _nea4)
    else:
        add(_old, _new, "EQUIVALENT", _nea4)

# ---------------- 969071f (#171: TypedTradeWire{1,2,3} -> AbstractTradeWire* leaves) ----------------
_n969 = ("969071f: moved to AbstractTradeWire{1,2,3}* with identical statement text (pairdiff: no S lines). Context only drops the "
    "section `variable {d m l r : Ptr} {s t u : SvmState} {k n : Nat}` (statement binds/elaborates the same names; dropping "
    "unused implicit variables adds no hypothesis). Changed deps are renames with identical bodies: TypedTradeWire2.TrackedPost -> "
    "AbstractTradeWire2.TrackPost, TypedTradeWire3.Quad -> AbstractTradeWire3.TQuad (fields d m p), QR over TQuad, FeeStage "
    "identical fields. Token-2022 #180 chain helpers stay SUBSUMED-HELPER of the unflagged user-facing Token-2022 trace theorems")
_ren = {"TypedTradeWire1.": "AbstractTradeWire1.", "TypedTradeWire2.": "AbstractTradeWire2.", "TypedTradeWire3.": "AbstractTradeWire3."}
for _old in ['TypedToken2022Chain.DmpLift.caseA_pre', 'TypedToken2022Chain.DmpLift.dexOut', 'TypedToken2022Chain.DmpLift.dmp_stepFacts', 'TypedToken2022Chain.DmpLift.frozen_out', 'TypedToken2022Chain.DmpLift.uPred_old', 'TypedToken2022Chain.LiquidationLift.fee_stage', 'TypedToken2022Chain.RecordLift.handleTradeWithMatcher_core_spec', 'TypedToken2022Chain.RecordLift.op23_tail', 'TypedTradeWire3.handleTradeWithMatcher_h2b_im_enforced', 'TypedTradeWire3.handleTradeWithMatcher_pres', 'TypedTradeWire3.tradeDispatch_spec']:
    _prior = [r for r in R if r[0] == V + _old]
    _pr = _prior[-1] if _prior else None
    _new = _pr[1] if _pr else [_old]
    _new = [next((n.replace(a, b) for a, b in _ren.items() if n.split("@")[0].replace(V, "").startswith(a)), n) for n in _new]
    if _pr:
        add(_old, _new, _pr[2], _pr[3] + " || " + _n969)
    else:
        add(_old, _new, "EQUIVALENT", _n969)

# 969071f: every remaining pin onto a deleted TypedTradeWire{1,2,3} helper follows its verbatim move to AbstractTradeWire* (pairdiff: identical)
_tw = {"TypedTradeWire1.": "AbstractTradeWire1.", "TypedTradeWire2.": "AbstractTradeWire2.", "TypedTradeWire3.": "AbstractTradeWire3."}
R[:] = [(o, [next((n.replace(a, b) for a, b in _tw.items() if n.replace(V, "").startswith(a)), n) for n in news], v, r) for (o, news, v, r) in R]

# ---------------- 3b7e619 (#171: TypedInsRequest/VaultAmm/CoreIns/CompanionSuite -> Abstract*) ----------------
_n3b7 = ("3b7e619: statement identical modulo module qualifiers TypedInsRequestCloseExists/TypedCompanionSuite/"
    "TypedVaultAmmRewards -> Abstract* (ReqPost, AmmFeedAccepted, AmmQuoteBounds, PvMktCountSpec, pvNavCtx, "
    "PvOpenSpotAlignedConcl: identical text). The vault deposit no-dilution `depositNoDilution%` macro changed only those "
    "qualifiers, so its expansion is still the old exact-mint / no-dilution conclusion; AMM paused/allowed/caps enforcement "
    "statement identical. No new sorry/axiom/native_decide; program source unchanged")
_mv = {"TypedCompanionStrengthened.oracleAmm_match_enforces_paused_allowed_and_caps": "AbstractCompanionMatchers.oracleAmm_match_enforces_paused_allowed_and_caps",
       "TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws": "AbstractCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws"}
for _old in ['TypedCancelRequeue.ins_cancel_request_exists', 'TypedCompanionStrengthened.oracleAmm_match_enforces_paused_allowed_and_caps', 'TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws', 'TypedVaultDepositNoDilution.dispatch_spot_no_dilution', 'TypedVaultDepositNoDilution.handleDepositVault_spot_no_dilution']:
    _prior = [r for r in R if r[0] == V + _old]
    _pr = _prior[-1] if _prior else None
    _new = [_mv[_old]] if _old in _mv else (_pr[1] if _pr else [_old])
    if _pr:
        add(_old, _new, _pr[2], _pr[3] + " || " + _n3b7)
    else:
        add(_old, _new, "EQUIVALENT", _n3b7)
# any remaining pin onto the deleted TypedCoreInsBufLink copy follows the verbatim move
R[:] = [(o, [n.replace("TypedCoreInsBufLink.", "AbstractCoreInsBufLink.") for n in news], v, r) for (o, news, v, r) in R]

# ---------------- 0d8db03 (#171: TypedLiveWinner/ResolveWinner/ResolveFrontedDebt/CoreExactRules -> Abstract*) ----------------
_n0d8 = ("0d8db03: moved to Abstract{CoreExactRules*,LiveWinnerSeq,ResolveWinnerClaim}; statement identical modulo module "
    "qualifiers, or identical after (a) binders hoisted into section `variable`s in the same order with hypotheses kept via "
    "`include` (genesis/initStep/tr/bounds16/parse16/length16/opcode16/run16 for the resolved-winner payout + haircut bound; "
    "hv/hLo/hHi/hZ for applySidePay bounds; unreferenced extra variables such as s'/cFinal/txs are not included), "
    "(b) adlActive/mode0 `WdIffGuard(...)` notation, which expands (via PropOi) to the old conclusion token-for-token "
    "(exists effProp = proportional clamp, status=WINDDOWN <-> AdlFloorGuard, guard -> WdArm, not guard -> ACTIVE /\\ ActArm). "
    "Dropped section `include hSp hPF` / RoundingBounds notation copy only remove hypotheses or are re-declared identically. "
    "All changed reachable defs (gainK, lossK, realizeD, Payout, Live*/Solvent*/marked*/waterfall*, winGain, DMPChecks, "
    "checkDMP, PFrame, ...) have identical text. Exact winner payout (#184), haircut bound, liquidation-of-unhealthy-only + exact "
    "fee, spread bands, funding snap unchanged. No new sorry/axiom/native_decide; program source unchanged")
_ren = {"TypedCoreExactRules.": "AbstractCoreExactRules.", "TypedLiveWinnerSeq.": "AbstractLiveWinnerSeq.",
        "TypedResolveWinnerClaim.": "AbstractResolveWinnerClaim."}
for _old in ['TypedCoreExactRules.adlActive_winddown_iff_adl_guard', 'TypedCoreExactRules.applyExecSpread_clamp_band', 'TypedCoreExactRules.applySidePay_long_exact', 'TypedCoreExactRules.compiled_applySidePay_reduced_bound', 'TypedCoreExactRules.computeMarginReq_exact', 'TypedCoreExactRules.handleLiquidate_active_preserves_adl_min_or_winddown', 'TypedCoreExactRules.handleLiquidate_rejects_healthy_victim', 'TypedCoreExactRules.handleLiquidate_trigger_and_exact_fee', 'TypedCoreExactRules.handleTradeWithMatcher_binds_limit_and_buy', 'TypedCoreExactRules.handleTrade_open_arm_spread_band', 'TypedCoreExactRules.handleUpdateOracle_funding_and_snap', 'TypedCoreExactRules.mode0_winddown_iff_adl_guard', 'TypedCoreExactRules.op12_anti_selective_sibling_fresh', 'TypedCoreExactRules.settleMatcherOffersLoop_leg_step', 'TypedCoreExactRules.tradeCore_mode0_spread_band', 'TypedLiveWinnerSeq.permissionless_live_realize_flat_winner_exact_seq', 'TypedResolveWinnerClaim.genesis_resolveMarket_claimResolved_zero_debt_full_payout', 'TypedResolveWinnerClaim.genesis_resolveMarket_claimTrace_winner_haircut_bound', 'TypedWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain', 'TypedWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain']:
    _prior = [r for r in R if r[0] == V + _old]
    _pr = _prior[-1] if _prior else None
    _new = _pr[1] if _pr else [_old]
    if not _new or _new == ["-"]:
        _new = [_old]
    _new = [next((n.replace(a, b) for a, b in _ren.items() if n.replace(V, "").startswith(a)), n) for n in _new]
    if _pr:
        add(_old, _new, _pr[2], _pr[3] + " || " + _n0d8)
    else:
        add(_old, _new, "EQUIVALENT", _n0d8)
R[:] = [(o, [next((n.replace(a, b) for a, b in _ren.items() if n.replace(V, "").startswith(a)), n) for n in news], v, r) for (o, news, v, r) in R]

# ---------------- ef2bb2f (#171: TypedSimpleSpecs/GenesisReachable/BufferNavAndBounty/IncMintCpi -> Abstract*) ----------------
_nef2 = ("ef2bb2f: genesis-reachability cone. Statements/section variables identical except the module qualifier "
    "TypedGenesisReachable -> AbstractGenesisReachable on CleanGenesis / InitDexStep; both definitions (and AgaveTrace, "
    "VaultScopedTrace) have byte-identical text and unchanged closure - same allowed init steps, same trace relation, no "
    "'no other users' premise, no narrowed op set. The only other 'changed' deps (metas / mintKey / payerKey) are theorem binder "
    "names mis-resolved by short name to unchanged fixture defs (Token2022InitFixture / AbstractVaultDepositPre), whose text "
    "is identical anyway. handleInitPortfolio_spec moved to AbstractSimpleSpecs verbatim (new section variables unreferenced). "
    "No new sorry/axiom/native_decide; program source unchanged")
_ren = {"TypedSimpleSpecs.": "AbstractSimpleSpecs.", "TypedGenesisReachable.": "AbstractGenesisReachable."}
for _old in ['TypedBufDelayedExitGenesis.buf_delayed_exit_from_genesis_other_users', 'TypedGenesisFlatExit.core_unconditional_flat_withdraw_from_genesis', 'TypedGenesisNonFlatExits.ins_delayed_request_and_withdraw_from_genesis', 'TypedGenesisNonFlatExits.op7_withdraw_open_multiLeg_from_genesis', 'TypedInsDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users', 'TypedInsResolvedExitEndToEnd.ins_resolved_delayed_exit_end_to_end', 'TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis', 'TypedMultiDexUnscopedExit.multiDex_core_flat_withdraw_from_genesis', 'TypedMultiDexUnscopedExit.multiDex_portfolio_le_vault_from_genesis', 'TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory', 'TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory', 'TypedResolveDebtTrace.genesis_dispatch_resolveMarket_fronted_le_trace_debt', 'TypedResolveDebtTrace.genesis_resolve_insLp_queued_payout_loss_bound', 'TypedResolveWinnerClaim.genesis_resolveMarket_claimResolved_zero_debt_full_payout', 'TypedResolveWinnerClaim.genesis_resolveMarket_claimTrace_winner_haircut_bound', 'TypedResolveWinnerGenesisWitness.concrete_genesis_zero_debt_resolve_witness', 'TypedResolveWinnerHaircut.genesis_dispatch_resolveMarket_winner_haircut_le_trace_debt', 'TypedSimpleSpecs.handleInitPortfolio_spec', 'TypedWindDownGenesisFull.winddown_composed_exit_from_genesis_book', 'TypedWindDownReachablePlan.reachable_winddown_composed_exit_from_genesis']:
    _prior = [r for r in R if r[0] == V + _old]
    _pr = _prior[-1] if _prior else None
    _new = _pr[1] if _pr else [_old]
    if not _new:
        _new = [_old]
    _new = [next((n.replace(a, b) for a, b in _ren.items() if n.replace(V, "").startswith(a)), n) for n in _new]
    if _pr:
        add(_old, _new, _pr[2], _pr[3] + " || " + _nef2)
    else:
        add(_old, _new, "EQUIVALENT", _nef2)
R[:] = [(o, [next((n.replace(a, b) for a, b in _ren.items() if n.replace(V, "").startswith(a)), n) for n in news], v, r) for (o, news, v, r) in R]

# ---------------- 97e5002 (#171: TypedAuthenticCore* + TypedGovernanceSpecs + TypedVaultSpecs -> Abstract*) ----------------
for _n in ["handleDepositCollateral_complete", "handleDepositCollateral_spec", "handleWithdrawCollateral_spec"]:
    _prior = [r for r in R if r[0] == V + "TypedVaultSpecs." + _n]
    add("TypedVaultSpecs." + _n, ["AbstractVaultSpecs." + _n], _prior[-1][2] if _prior else "EQUIVALENT",
        ((_prior[-1][3] + " || ") if _prior else "") +
        "97e5002: moved to AbstractVaultSpecs; the hypotheses hB (AgaveTxBounds) / hPol (CpiPolicyAgave) / hNe22 (pid != Token-2022) "
        "and implicit hCpi/post were hoisted into section `variable`s and kept via `include hB hPol hNe22`; the rest of the "
        "statement (exact capital / vault / SPL deltas, owner signer, IM check on withdraw, completeness) is token-identical and "
        "its closure unchanged. No new sorry/axiom/native_decide; program source unchanged")
R[:] = [(o, [n.replace("TypedVaultSpecs.", "AbstractVaultSpecs.") for n in news], v, r) for (o, news, v, r) in R]

# ---------------- 3cd058e (#171: TypedKernelInv/ResolvedSweep/LiqFee/LiveRefresh/TradeAnd/EntrypointDispatch -> Abstract*) ----------------
for _old in ["TypedOracleTradeIdK.dmp_frozen_of_oracleEq", "TypedTradeWire3.handleTradeWithMatcher_h2b_im_enforced"]:
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, _prior[-1][1], _prior[-1][2], _prior[-1][3] + " || 3cd058e: statement identical modulo module qualifier "
        "(TypedKernelInvPfl.PflFoot -> AbstractKernelInvPfl.PflFoot; TypedTradeAndLiqSpecs.MatcherSettlement -> "
        "AbstractTradeAndLiqSpecs.MatcherSettlement), byte-identical definitions, closure unchanged; IM-enforced-on-trade unchanged")

# ---------------- ca1d7ab strangler-fig reduction (1,886 files deleted; Promise* stack) - story-level verdicts ----------------
_CA1 = {'S01 insurance LP exit': 'kept: Layer-0 compiled BACKWARD handler specs (compiled_withdraw_exact_payout, compiled_withdraw_timer_gate, compiled_requestWithdraw_locks_timer, compiled_deposit_pricing_and_cpi) + PromiseInsuranceLp (ins_delayed_withdraw_pays_at_most_cap_compiled backward; ins_lp_share_conservation_compiled with Core steps as MktInsStepLaw HYPOTHESES = G5; exit game = MODEL). LOST: compiled forward existence of request/withdraw/cancel/close dispatch, end-to-end delayed & resolved exits with zero InsCrossTxSync, genesis-with-other-users exits, compiled minPayout slippage enforcement, compiled share-ledger trace invariants, derived MktInsStepLaw for all 21 Core handlers, pool NAV over Agave histories', 'S02 buffer pool LP exit': 'kept: Layer-0 backward withdraw/deposit specs (shared handleWithdrawK cone) + handleWithdrawBuffer_gen. LOST: compiled forward buffer delayed exit end-to-end/genesis/multi-user witness, buffer trace cash conservation, UNCONDITIONAL bounty-not-claimable (now conditional on WaveHandlers = G1)', 'S03 vault LP (deposit no-dilution, queued exit, Op 9, takeover)': 'kept: percolatorVault_deposit_withdraw_nav_bounds (backward, intermediate states NOT tied to entry state per PROOFS 4.5), vault_dust_burn_always_exits / vault_hysteresis_headroom (gate kernel), vault_takeover_authorization (backward), certified_percolatorVault_{deposit,withdraw}_sound (backward); no-dilution / sovereign exit = MODEL (G4). LOST: compiled deposit no-dilution (dispatch_spot_no_dilution), compiled payout <= spot equity / NAV, compiled queued-exit exact payout + liveness (#152), queue non-interference (#134), share-ledger traces incl. Op 9 (#198), owner-signer checks for vault Ops 2/3/6, certified forward delayed request/withdraw existence, Op 7/8 AMM-exit specs', 'S04 trader reduce/close off-mark + Op23 matcher (#199)': 'kept: handleTradeWithMatcher_spec / _auth_spec (backward), reduce_only_never_increases_risk (arithmetic), compiled_close_strictly_reduces_position (kernel). LOST: all compiled forward reduce/close existence incl. #199 under-IM full close off-mark, #140/#145 settled Oracle-AMM dispatch exits, #157 LP grow/flip, #159 mode-4 both-leg IM enforcement on Op 11/23 (BACKWARD safety), h2b per-opening-leg IM enforcement', 'S05 liquidation (flash-loan mode 0/1, fee, loop refusals, multi-leg)': 'kept: compiled_liquidate_passes_guard, healthy_position_immune_to_liquidation (compiled backward), compiled_firewall_exhausts_equity_first / compiled_buffer_absorbs_shortfall (kernels). LOST: exact mode-0/mode-1 liquidation effects + fee/capital (#132/#137), same-slot / cross-market / mixed no-loop refusals (#137/#161), per-slot total-fee bounds, multi-leg constructive liquidation (mode 0 + mode 1 = flash-loan path), unsigned bankrupt liquidation existence', 'S06 buffer-charge provenance (#178/#182)': "kept: kernel-level compiled_buffer_absorbs_shortfall / compiled_firewall_exhausts_equity_first only. LOST: 'only a bankrupt liquidation / dead-leg clear can charge the buffer' over all 21 Core ops, per-tx settlement origin (#178/#182 lineage), counter frames for trade / matcher / deposit / withdraw / refresh / resolve / takeover, trace conservation of the shortfall waterfall", 'S07 exact Core rules / PnL solvency / market sums': 'kept: Core kernel specs (computeMarginReq_spec, legCloseCap_spec, deriveAdlU64_spec ...), handleUpdateOracle_spec / core_op4_oracle_auth_and_clamp. LOST: exact spread bands (Op 11/23/tradeCore), Op 23 limit/buy binding, side-pay exact + reduced bounds, compiled funding+snap rule (G8), Op 12 anti-selective sibling freshness, ADL guard iff, PnL-solvency / full-inv / bounty traces (now conditional on WaveHandlers = G1)', 'S08 winner payout / resolved claim / debt (#184)': 'kept: handleClaimResolved_spec (backward), payout_matches_compiled_claim (definitional), realizeWinnerPnl_spec (kernel). LOST: #184 general winner open->close->realise->withdraw exact payout, #162 fronted winner chains (single/multi-leg), live-refresh winner existence, genesis resolve->claim zero-debt full payout and haircut <= trace debt, fronted-debt invariants', 'S09 wind-down / outage exits': 'kept: compiled_startWindDown_needs_stale_oracle, compiled_withdraw_needs_owner_signature (backward); permissionless progress + bounded exit game = MODEL (G3). LOST: every constructive compiled wind-down step (Op 10 probe, 13 clear incl. losing/mixed legs, 14, 16, 17), composed zero-OI / mixed drain exits, genesis-to-exit wind-down, multi-market outage exit, Op 19 close-account existence', 'S10 flat exit / genesis / owner NI / multi-DEX': 'kept: compiled_withdraw_guards_match_model (backward); flat-cash exit, other-users NI, five-bucket conservation = CoreWorld MODEL; compiled lift flat_exit_lifts_to_compiled and compiled_trace_* conditional on undischarged RefinesStep / WaveHandlers (G1/G2). LOST: unconditional compiled vault_never_insolvent / no_unauthorized_outflow / bounty_not_claimable, genesis flat withdraw (incl. multi-DEX), owner-scoped NI on compiled traces, open multi-leg withdraw constructive, Core.dispatch withdrawCollateral existence + exact payment, CPI end-to-end for insurance/buffer withdraw', 'S11 oracle-field frame': 'kept: core_rules_and_authorities_frozen (MODEL). LOST: compiled dispatcher-level oracle-field frame over all 21 ops (#139)', 'S12 Token-2022 chain preservation (#180)': 'kept: Token-2022 guard / InitDex extension / TransferChecked commit specs (backward) + one concrete InitDex fixture. LOST: Token-2022 global-invariant preservation over compiled traces (#180), scoped history and thaw witnesses, owner-pin traces', 'S13 governance / incentives traces': 'kept: backward lock/vote/unlock/close and claim specs, certified *_sound (backward), escrow/claim exit games = MODEL. LOST: compiled governance escrow solvency + proposal-authorization + terminal-veto traces, compiled incentives mint-cap/supply + cross-user NI traces, certified + compiled lock->vote->wait->unlock and two-LP claim liveness', 'S14 reward claims / epoch liveness': 'kept: rewardModule_deposit_claim_conserved, certified_rewardModule_claimQuote_sound (backward). LOST: compiled ClaimQuote / SettleEpoch existence and trace liveness, reward DB trace invariants, certified claim payment existence', 'S15 companion matcher strengthening': 'kept: Layer-0 companion backward specs (limitMatcher_place_requires_owner_signer, ewma clamp, oracle AMM bounds). LOST: limit-matcher cancel owner-signer, latched stop fill after retrace, EWMA input-to-output band frame, AMM paused/allowed/caps enforcement composite', 'S16 certified ELF entrypoint': 'kept: per-leaf entry_ok_iff + backward *_sound leaves (conditional on CheckedArtifact, G6). LOST: core_entrypoint_exit_exists / noninterference / protocol, certified forward insurance/vault payment and delayed request/withdraw existence', 'S99 other': 'kept: compiled_cancelWithdraw_resets_start_slot (insurance, backward). LOST: insurance and vault cancel -> re-request cross-tx existence and stored-cap growth'}
_CA1S = {'TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot': (['AbstractInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot'], 'EQUIVALENT', 'ca1d7ab: was a type_of% re-export of AbstractInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot, which survives with the same hypotheses and conclusion'), 'TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer': (['AbstractInsuranceSpecs.compiled_requestWithdraw_locks_timer'], 'EQUIVALENT', 'ca1d7ab: was a type_of% re-export of AbstractInsuranceSpecs.compiled_requestWithdraw_locks_timer, which survives with the same hypotheses and conclusion'), 'TypedEntrypointDispatch.entry_ok_iff': (['TypedCertifiedCore.entry_ok_iff'], 'SUBSUMED-HELPER', 'ca1d7ab: the generic BinaryEntrypoint routing lemma is restated per certified leaf (TypedCertified*.entry_ok_iff: entrypoint = (0,post) <-> dispatch = .ok post)'), 'TypedCoreExactRules.handleLiquidate_rejects_healthy_victim': (['PromiseCoreLiqAndAdl.healthy_position_immune_to_liquidation'], 'EQUIVALENT', "ca1d7ab: healthy_position_immune_to_liquidation is compiled: if the handler's own settlement at its own clock sample leaves shortfall 0 and cachedMm <= capital + lockedMm + posPnl, handleLiquidate cannot return .ok - same health predicate and same post-settlement state as the old rejection theorem (hand mapping)"), 'TypedCoreExactRules.computeMarginReq_exact': (['Percolator.Core.Kernels.Specs.computeMarginReq_spec'], 'EQUIVALENT', 'ca1d7ab: computeMarginReq_spec gives r = marginReqNat eff mark bps = if eff = 0 then 0 else ((eff*mark + 1e6 - 1)/1e6 * bps + 1e4 - 1)/1e4, i.e. the old exact formula (POS_SCALE = 1e6, BPS_DEN = 1e4); stack premise StackRoom s 16 is dischargeable')}
_CA1R = {'S01 insurance LP exit': ['TypedAgavePoolHistoryProjection.agaveTrace_general_pool_nav', 'TypedAgavePoolHistoryProjection.agaveTrace_projects_committedPoolHistory', 'TypedAuthenticInterleavedPoolHistory.interleaved_agave_module_pool_nav', 'TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists', 'TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists', 'TypedCoreInsBufLink.combinedInsStep_withdrawal_obstruction', 'TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws', 'TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws', 'TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws', 'TypedCorePoolHistoryProjection.authenticCpi_f13_wellFormed_compatible', 'TypedCorePoolHistoryProjection.history_pool_nav', 'TypedCorePoolNavComplete.compiled_bufferDeposit_fair', 'TypedCorePoolNavComplete.compiled_buffer_withdraw_exact_share_burn', 'TypedCorePoolNavComplete.compiled_core_and_pool_trace_nav', 'TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws', 'TypedCorePoolNavComplete.compiled_insurance_withdraw_exact_share_burn', 'TypedInsCancelExists.ins_cancel_dispatch_exists', 'TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end', 'TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end', 'TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end', 'TypedInsDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users', 'TypedInsDelayedExitMath.compiled_ins_buf_queue_summary', 'TypedInsNoDilutionStep.full_step_preserves_lp_holding', 'TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace', 'TypedInsRequestCloseExists.handleCloseReceipt_exists', 'TypedInsRequestCloseExists.handleRequestWithdrawK_exists', 'TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists', 'TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists', 'TypedInsRequestCloseExists.ins_requestWithdraw_live_witness', 'TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_pay_lift', 'TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_settlement', 'TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_vault_debit', 'TypedInsResolvedExitEndToEnd.ins_resolved_delayed_exit_end_to_end', 'TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis', 'TypedInsResolvedExitWitness.ins_resolved_delayed_exit_5stage_witness', 'TypedInsResolvedExitWitnessDep.stage2_lpB_deposit', 'TypedInsResolvedExitWitnessSteps3a.stage3a_refresh_winner', 'TypedInsResolvedExitWitnessSteps3b.stage3b_liquidate_bankrupt', 'TypedInsResolvedExitWitnessStepsA.stage2a_core_deposit_insurance', 'TypedInsResolvedExitWitnessStepsA.stage2b_lpB_deposit_mod', 'TypedInsResolvedExitWitnessStepsB.stage3a_refresh_winner', 'TypedInsResolvedExitWitnessStepsB.stage3b_liquidate_bankrupt', 'TypedInsResolvedExitWitnessWd.stage5_resolved_withdraw', 'TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot', 'TypedInsSlippageAndNoSat.compiled_deposit_min_shares_floor', 'TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer', 'TypedInsSlippageAndNoSat.ins_deposit_min_shares_bound', 'TypedInsWithdrawExists.handleWithdrawK_exists', 'TypedInsWithdrawMinPayout.handleWithdrawK_legacy9_minPayout_zero', 'TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced', 'TypedInsWithdrawMinPayout.handleWithdrawK_rejects_below_minPayout', 'TypedInsWithdrawPayment.handleWithdrawK_payment_exists', 'TypedModuleMathAndIns.first_ins_deposit_locks_donation', 'TypedModuleMathAndIns.insModule_close_requires_empty_receipt', 'TypedModuleMathAndIns.insModule_deposit_fresh_receipt_requires_signer', 'TypedModuleMathAndIns.insModule_deposit_share_mint', 'TypedModuleMathAndIns.insModule_deposit_withdraw_share_conserved', 'TypedModuleMathAndIns.insModule_late_depositor_unconditional_cash_floor', 'TypedModuleMathAndIns.insModule_withdraw_share_burn', 'TypedModuleMathAndIns.mktInsStepLaw_of_repayRecord', 'TypedSameSlotPoolInsWithdraw.ins_dispatch_step', 'TypedShareLedgerInsWithdraw.ins_compiled_trace_dead_immutable', 'TypedShareLedgerInsWithdraw.ins_compiled_trace_preserves_shareLedgerInv'], 'S02 buffer pool LP exit': ['TypedBufDelayedExitEndToEnd.buf_delayed_exit_end_to_end', 'TypedBufDelayedExitEndToEnd.compiled_ins_buf_queue_cumCharged_eq_of_end', 'TypedBufDelayedExitGenesis.buf_delayed_exit_from_genesis_other_users', 'TypedBufDelayedExitWdCore.bufWd_coreCpi', 'TypedBufDelayedExitWdEnd.bufWd_endToEnd', 'TypedBufDelayedExitWitness.buf_delayed_exit_multi_user_witness', 'TypedBufferExitLiveness.bufferTrace_cash_conservation', 'TypedBufferExitLiveness.bufferTrace_sequential_residual_redemption', 'TypedBufferMintExact.compiled_bufferDeposit_pricing_and_cpi', 'TypedBufferNavAndBounty.bounty_unconditional_witness', 'TypedBufferNavAndBounty.combinedBufTrace_refines_bufferTrace', 'TypedBufferNavAndBounty.insPoolTrace_nav_nondecreasing', 'TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_from_insTrace', 'TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_unconditional'], 'S03 vault LP (deposit no-dilution, queued exit, Op 9, takeover)': ['TypedCertifiedPercolatorVault.certified_percolatorVault_request_delayed_exists', 'TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists', 'TypedDustRouting.resolved_dust_routing_exhaustive', 'TypedSameSlotPool.fresh_slot_net', 'TypedSameSlotPool.fresh_slot_payout', 'TypedShareLedgerOps.ins_cancel_effect', 'TypedShareLedgerOps.ins_dispatch_cancel_run', 'TypedShareLedgerOps.ins_init_ledger', 'TypedShareLedgerVault.vault_dispatch_cancel_run', 'TypedShareLedgerVault.vault_init_ledger', 'TypedShareLedgerVaultTrace.vault_compiled_trace_bootstrapped_dead_immutable', 'TypedShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger', 'TypedVaultAmmExit.amm_exit_mode_reduce_only', 'TypedVaultAmmExit.dust_request_cannot_trigger_amm_exit', 'TypedVaultAmmExit.vault_amm_exit_enables_lp_withdraw', 'TypedVaultAmmExit.vault_amm_exit_request_spec', 'TypedVaultAmmExit.vault_amm_exit_trigger_iff', 'TypedVaultAmmExit.vault_pending_deltas_compiled', 'TypedVaultAmmExit.vault_totalPendingShares_conserved', 'TypedVaultAmmRewards.compiled_pvDepositPairAligned_spec', 'TypedVaultAmmRewards.compiled_pv_cancelWithdraw_resets_start_slot', 'TypedVaultAmmRewards.compiled_pv_deposit_updates_minShares_and_startSlot', 'TypedVaultAmmRewards.compiled_pv_exitCap_gate_and_cap', 'TypedVaultAmmRewards.compiled_pv_requestWithdraw_locks_timer_and_cap', 'TypedVaultAmmRewards.compiled_pv_withdraw_caps_reward_at_request', 'TypedVaultAmmRewards.handleDepositVault_open_requires_spot_aligned', 'TypedVaultAmmRewards.vault_bounty_not_claimable', 'TypedVaultAuditSpecs.handleWithdrawVault_totalPendingShares', 'TypedVaultAuditSpecs.op7_full_preconditions_and_ungriefability', 'TypedVaultAuditSpecs.op8_full_preconditions_and_symmetric_ungriefability', 'TypedVaultAuditSpecs.verifyLeg_mode0_allows_stale_gen', 'TypedVaultCancelExists.vault_cancel_dispatch_exists', 'TypedVaultCpiDischarge.handleWithdrawVault_end_to_end', 'TypedVaultCpiDischarge.pv_coreFacts_offCurve', 'TypedVaultCpiDischarge.pv_coreFacts_pda', 'TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end', 'TypedVaultCpiDischarge.vault_withdraw_end_to_end_witness', 'TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch', 'TypedVaultDepositNavPost.dispatch_spot_no_dilution_final_nav', 'TypedVaultDepositNoDilution.dispatch_spot_no_dilution', 'TypedVaultDepositNoDilution.handleDepositVault_spot_no_dilution', 'TypedVaultDepositWitnessFinal.open_vault_deposit_dispatch_no_dilution_witness', 'TypedVaultLpCompiledWitness.witness_vaultSetMatcherCpi_headline', 'TypedVaultLpHistory.vault_lp_delta_no_unpinned_matcher_fill', 'TypedVaultLpHistory.vault_lp_history_rule_bounded_ni', 'TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni', 'TypedVaultLpNavMath.queued_payout_le_live', 'TypedVaultLpNonVacuity.witness_history_cancel_headline', 'TypedVaultLpNonVacuity.witness_history_deposit_headline', 'TypedVaultLpNonVacuity.witness_history_positive_withdraw_headline', 'TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi', 'TypedVaultLpRequestWitness.witness_history_requestWithdraw_headline', 'TypedVaultLpStepProof.step_vaultWithdrawCpi_ni', 'TypedVaultLpStepProof.vault_takeover_cpi_preserves_world_inv', 'TypedVaultLpTakeoverCert.feeBlock_frame_and_room', 'TypedVaultLpTakeoverCore.core_liquidate_takeover_keeper_delta', 'TypedVaultLpTakeoverLink.pv_takeover_preserves_world_inv', 'TypedVaultOpenDelayedDischarge.handleWithdrawVault_delayed_of_core_op7', 'TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7', 'TypedVaultOpenDelayedDischarge.linked_core_op7_trail_exists', 'TypedVaultOpenDelayedDischarge.payContractTrail5x_of_core_op7', 'TypedVaultOpenDelayedDischarge.payContractTrail_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7', 'TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7', 'TypedVaultOpenDelayedFinal.open_delayed_fixture_core_facts', 'TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness', 'TypedVaultOpenDelayedWitness.requested_delayed_open_op7_incompatible', 'TypedVaultOpenTrailGeneral.vault_delayed_request_and_dispatch_general', 'TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general', 'TypedVaultQueueNiTrace.compiled_vault_queue_ni', 'TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout', 'TypedVaultQueueStory.compiled_lp_a_exit_liveness', 'TypedVaultSpotAlignedSufficiency.pvCheckDepositSpotAligned_exists', 'TypedVaultSpotAlignedSufficiency.pvCheckDepositSpotAligned_exists_of_flat', 'TypedVaultSpotAlignedSufficiency.withdrawSafety_of_spot_aligned', 'TypedVaultWithdrawFinal.handleWithdrawVault_flat_exists', 'TypedVaultWithdrawFull.handleRequestWithdrawVault_delayed_exists', 'TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists', 'TypedVaultWithdrawFull.handleWithdrawVault_full_exists', 'TypedVaultWithdrawFull.handleWithdrawVault_open_lp_exists', 'TypedVaultWithdrawFull.vault_delayed_request_and_withdraw_pos_cross_tx', 'TypedVaultWithdrawFull.withdrawSafety_open_one_market_witness', 'TypedVaultWithdrawSpotSafety.checked_live_spot_equity_equals_nav', 'TypedVaultWithdrawSpotSafety.compiled_pricing_le_spot_equity', 'TypedVaultWithdrawSpotSafety.dispatch_diverged_active_leg_rejects', 'TypedVaultWithdrawSpotSafety.flat_withdraw_safety', 'TypedVaultWithdrawSpotSafety.handleWithdrawVault_flat_trailing_exists', 'TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity', 'TypedVaultWithdrawSpotSafety.handleWithdrawVault_winddown_without_live_feed_exists', 'TypedVaultWithdrawSpotSafety.mid_ramp_withdrawal_rejection_witness', 'TypedVaultWithdrawSpotSafety.queued_payout_le_live', 'TypedVaultWithdrawSpotSafety.resolved_zero_feed_withdrawal_witness', 'TypedVaultWithdrawSpotSafety.vault_stalled_oracle_winddown_exit_exists', 'TypedWithdrawQueueNi.insRequest_receipt_ni', 'TypedWithdrawQueueNi.protected_payout_never_shrinks', 'TypedWithdrawQueueNiAgave.insClose_requires_owner_signer', 'TypedWithdrawQueueNiAgave.protected_matured_receipt_ni', 'TypedWithdrawQueueNiAgave.pvCancel_requires_owner_signer', 'TypedWithdrawQueueNiAgave.pvDeposit_requires_owner_signer', 'TypedWithdrawQueueNiAgave.pvWithdraw_requires_owner_signer'], 'S04 trader reduce/close off-mark + Op23 matcher (#199)': ['TypedMode4BothIm.tradeNettedCore_bothIm', 'TypedMode4BothIm.tradeNettedCore_flip_or_grow_im', 'TypedMode4BothImDispatch.dispatch_op23_bothIm', 'TypedMode4BothImDispatch.entrypoint_op11_bothIm', 'TypedMode4BothImDispatch.entrypoint_op23_bothIm', 'TypedMode4BothImDispatch.handleTradeWithMatcher_bothIm', 'TypedMode4BothImOp11.dispatch_op11_bothIm', 'TypedMode4BothImOp11.handleTrade_bothIm', 'TypedMode4FlipWitness.witness_flip_q6_accepts_bothIm', 'TypedMode4FlipWitness.witness_flip_q7_rejects_im', 'TypedOp23BatchDispatch.dispatch_op23_reducing_batch_exists', 'TypedOp23CloseLongCor.dispatch_oracleAmm_close_long_mode1_adl_exists', 'TypedOp23CloseShortCor.dispatch_oracleAmm_close_short_mode4_exists', 'TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_entry_exists', 'TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_exists', 'TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeLong_mode4_exists', 'TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeShort_mode4_exists', 'TypedOp23LpGrowWitness.issue157_all_three_lp_regimes_witnessed', 'TypedOp23LpGrowWitnessA.witness_caseA_lpOpen_fromFlat_oracleAmm', 'TypedOp23LpGrowWitnessAmm.gRunMode4Entry', 'TypedOp23LpGrowWitnessB.witness_caseB_lpGrow_sameSide_oracleAmm', 'TypedOp23LpGrowWitnessC.witness_caseC_lpFlip_twoTx_oracleAmm', 'TypedOp23OracleAmmDispatch.dispatch_oracleAmm_reducing_adl_exists', 'TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_exists', 'TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_of_cpiReady', 'TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists', 'TypedOp23SettledWitness.witness_op23_winning_long_settled', 'TypedOp23SettledWitnessK2.witness_op23_k2_multi_offer_settled', 'TypedReduceOnlyForward.trader_reducing_close_forward_core_and_matcher', 'TypedReduceOnlyMultiLegDispatch.dispatch_matcher_reducing_multi_exists', 'TypedReduceOnlyMultiLegDispatch.tradeNettedCore_reducing_multi_exists', 'TypedReduceOnlyOffMark.legCloseCapU64_noAdl_ok', 'TypedReduceOnlyOffMark.oracleAmm_and_tradeCore_reducing_offMark_exists', 'TypedReduceOnlyOffMark.oracleAmm_and_tradeNettedCore_reducing_offMark_exists', 'TypedReduceOnlyOffMark.tradeCore_mode1_offMark_exists', 'TypedReduceOnlyOffMark.tradeNettedCore_reducing_offMark_exists', 'TypedTradeWire1.handleClearDeadLeg_core_spec', 'TypedTradeWire1.o13_fresh_branch', 'TypedTradeWire3.handleTradeWithMatcher_h2b_im_enforced', 'TypedTradeWire3.handleTradeWithMatcher_pres', 'TypedTradeWire3.tradeDispatch_spec'], 'S05 liquidation (flash-loan mode 0/1, fee, loop refusals, multi-leg)': ['TypedLiqBankruptcyFee.mode0_handleLiquidate_zero_fee', 'TypedLiqBankruptcyFee.mode0_liqFee_zero', 'TypedLiqCallFee.handleLiquidate_call_fee_and_capital', 'TypedLiqCrossNoLoop.handleLiquidate_partial_after_other_markets_errors', 'TypedLiqForwardHelpers.settleAndRefreshLeg_exists', 'TypedLiqLiveSelected.liquidate_selected_live', 'TypedLiqLiveWitness.live_stored_healthy_witness', 'TypedLiqMode1Chain.undercollateralized_portfolio_admits_liquidation', 'TypedLiqMode1Dispatch.core_dispatch_liquidate_mode1_exact', 'TypedLiqMode1Dispatch.handleLiquidate_mode1_exact_nonvacuous', 'TypedLiqMode1Headline.handleLiquidate_mode1_exact', 'TypedLiqMultiLegComplete.CoverageWitness.complete_theorem_instantiation_witness', 'TypedLiqMultiLegComplete.multiLeg_equity_below_mm_liquidation_complete', 'TypedLiqMultiLegComplete.multiLeg_mode0_constructive', 'TypedLiqMultiLegComplete.multiLeg_mode1_mtm_constructive', 'TypedLiqMultiLegCover.multiLeg_mode1_general_constructive', 'TypedLiqMultiLegExists.multiLeg_mode0_constructive', 'TypedLiqMultiLegFinal.multiLeg_mode1_mtm_constructive', 'TypedLiqNoLoop.handleLiquidate_partial_immediate_retry_errors', 'TypedLiqNoLoop.handleLiquidate_partial_second_errors_of_post', 'TypedLiqPartialRem.handleLiquidate_partial_post_healthy', 'TypedLiqPhases.liqPostFresh_split', 'TypedLiqSameMktMath.adlDust_jump_boundary', 'TypedLiqSameMktNoLoop.handleLiquidate_partial_after_mixed_mkts_errors', 'TypedLiqSameMktWitness.same_market_three_tx_headline_instantiation', 'TypedLiqSameMktWitness.same_market_three_tx_no_loop_witness', 'TypedLiqSelected.liquidate_selected', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_eff_slack', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_no_gain', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_plus_gain', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_freeCap_plus_lockedMm', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_notional_bps', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_raw_slack', 'TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_unhaircutted_uniform', 'TypedLiquidationExists.bankrupt_or_dead_portfolio_admits_unsigned_liquidation', 'TypedLiquidationExists.liquidate_mode0_constructive', 'TypedOpenStepLiqTx.handleLiquidate_step_equity'], 'S06 buffer-charge provenance (#178/#182)': ['TypedBufferShortfallAccounting.CompiledBufferStep.event_spec', 'TypedBufferShortfallAccounting.CompiledBufferStep.extract', 'TypedBufferShortfallAccounting.CompiledBufferTrace.counterTrace', 'TypedBufferShortfallAccounting.CompiledBufferTrace.provenance', 'TypedBufferShortfallAccounting.CounterLiquidation.adl_step', 'TypedBufferShortfallAccounting.CounterLiquidation.compiled_liquidation_charge_effect', 'TypedBufferShortfallAccounting.CounterLiquidation.mode0_effect', 'TypedBufferShortfallAccounting.CounterLiquidation.mode1_effect', 'TypedBufferShortfallAccounting.CounterLiquidation.prop_step', 'TypedBufferShortfallAccounting.CounterTrade.FinancialEffect.of_fields', 'TypedBufferShortfallAccounting.CounterTrade.compiled_trade_counter_frame', 'TypedBufferShortfallAccounting.CounterTrade.matcher_counter_frame', "TypedBufferShortfallAccounting.CounterTrade.op23_setup'", 'TypedBufferShortfallAccounting.CounterTrade.owned_quad', 'TypedBufferShortfallAccounting.CounterTrade.owned_valid', 'TypedBufferShortfallAccounting.CounterTrade.qf_cond', 'TypedBufferShortfallAccounting.buffer_shortfall_trace_conservation', 'TypedBufferShortfallAccounting.chargeEffect_zero', 'TypedBufferShortfallAccounting.clearDeadLeg_charge_effect', 'TypedBufferShortfallAccounting.compiled_bankruptcy_firewall_buffer_charge_exact', 'TypedBufferShortfallAccounting.compiled_bankruptcy_settle_buffer_charge_exact', 'TypedBufferShortfallAccounting.compiled_clearDeadLeg_charge_effect', 'TypedBufferShortfallAccounting.compiled_depositBuffer_counter_frame', 'TypedBufferShortfallAccounting.compiled_firewall_counter', 'TypedBufferShortfallAccounting.compiled_firewall_sibling_frame', 'TypedBufferShortfallAccounting.compiled_matcher_first_counter_frame', 'TypedBufferShortfallAccounting.compiled_order_witness', 'TypedBufferShortfallAccounting.compiled_refreshLeg_counter_frame', 'TypedBufferShortfallAccounting.compiled_resolveMarket_counter_frame', 'TypedBufferShortfallAccounting.compiled_settle_charge_effect', 'TypedBufferShortfallAccounting.compiled_settle_counter_certificate', 'TypedBufferShortfallAccounting.compiled_takeover_counter_frame', 'TypedBufferShortfallAccounting.compiled_withdrawBuffer_counter_frame', 'TypedBufferShortfallAccounting.compiled_writeOff_counter', 'TypedBufferShortfallAccounting.counterTrace_modular', 'TypedBufferShortfallAccounting.counter_certificate_trace_conservation', 'TypedBufferShortfallAccounting.cross_bankruptcy_sibling_frame_and_nat_order', 'TypedBufferShortfallAccounting.cross_bankruptcy_sibling_lockedMm_isolated_and_order_witness', 'TypedBufferShortfallAccounting.dust_counter_frame', 'TypedBufferShortfallAccounting.event_trace_conservation', 'TypedBufferShortfallAccounting.event_trace_sufficient_buffer', 'TypedBufferShortfallAccounting.exhausted_buffer_counterexample', 'TypedBufferShortfallAccounting.fin_counter_frame', 'TypedBufferShortfallAccounting.liq_prefix_state_with_mode', 'TypedBufferShortfallAccounting.nonbankrupt_ops_never_charge_buffer', 'TypedBufferShortfallAccounting.nonbankrupt_settle_never_charges_buffer', 'TypedBufferShortfallAccounting.nonbankrupt_writeOff_never_charges', 'TypedBufferShortfallAccounting.refreshLeg_counter_fields', 'TypedBufferShortfallAccounting.resolved_routing_counter_frame', 'TypedBufferShortfallAccounting.tail_counter_frame', 'TypedBufferShortfallAccounting.transaction_settlement_origin', 'TypedBufferShortfallAccounting.waterfall_shortfall_toNat', 'TypedBufferShortfallAccounting.winner_counter_frame'], 'S07 exact Core rules / PnL solvency / market sums': ['TypedCoreExactRules.adlActive_winddown_iff_adl_guard', 'TypedCoreExactRules.applyExecSpread_clamp_band', 'TypedCoreExactRules.applySidePay_long_exact', 'TypedCoreExactRules.compiled_applySidePay_reduced_bound', 'TypedCoreExactRules.computeMarginReq_exact', 'TypedCoreExactRules.handleLiquidate_active_preserves_adl_min_or_winddown', 'TypedCoreExactRules.handleLiquidate_rejects_healthy_victim', 'TypedCoreExactRules.handleLiquidate_trigger_and_exact_fee', 'TypedCoreExactRules.handleTradeWithMatcher_binds_limit_and_buy', 'TypedCoreExactRules.handleTrade_open_arm_spread_band', 'TypedCoreExactRules.handleUpdateOracle_funding_and_snap', 'TypedCoreExactRules.mode0_winddown_iff_adl_guard', 'TypedCoreExactRules.op12_anti_selective_sibling_fresh', 'TypedCoreExactRules.settleMatcherOffersLoop_leg_step', 'TypedCoreExactRules.tradeCore_mode0_spread_band', 'TypedMarketSumsTrace.programAgaveTrace_preserves_fullInv', 'TypedPnlSolvent.liquidation_dust_snap', 'TypedPnlSolvent.typed_bounty_not_claimable_maxFront5000', 'TypedPnlSolvent.typed_chain_bounty_not_claimable_maxFront5000', 'TypedPnlSolvent.winddown_shortfall_proRata_exit_solvent'], 'S08 winner payout / resolved claim / debt (#184)': ['TypedLiveRefresh.dispatch_refreshLeg_active_exists', 'TypedLiveRefresh.settle_live_nonbankrupt_exists', 'TypedLiveRefresh.winner_exists', 'TypedLiveWinnerSeq.permissionless_live_realize_flat_winner_exact_seq', 'TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory', 'TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory', 'TypedResolveDebtTrace.genesis_dispatch_resolveMarket_fronted_le_trace_debt', 'TypedResolveDebtTrace.genesis_resolve_insLp_queued_payout_loss_bound', 'TypedResolveFrontedDebt.compiled_settleAndRefreshLeg_preserves_debt', 'TypedResolveFrontedDebt.dispatch_resolveMarket_fronted_le_uncovered_debt', 'TypedResolveFrontedDebt.frontedDebtInv_trace', 'TypedResolveWinnerClaim.claimResolvedTrace_summary', 'TypedResolveWinnerClaim.genesis_resolveMarket_claimResolved_zero_debt_full_payout', 'TypedResolveWinnerClaim.genesis_resolveMarket_claimTrace_winner_haircut_bound', 'TypedResolveWinnerClaimStep.compiled_claimResolved_payout_effect', 'TypedResolveWinnerGenesisWitness.concrete_genesis_zero_debt_resolve_witness', 'TypedResolveWinnerHaircut.compiled_sweep_resolved_fields', 'TypedResolveWinnerHaircut.dispatch_resolveMarket_winner_haircut_le_uncovered_debt', 'TypedResolveWinnerHaircut.genesis_dispatch_resolveMarket_winner_haircut_le_trace_debt', 'TypedResolveWinnerHaircut.resolveMarket_winner_haircut_le_uncovered_debt', 'TypedResolveWinnerHaircut.resolve_winner_haircut_bound', 'TypedResolveWinnerMath.multi_winner_haircut_sum_bound', 'TypedResolveWinnerMath.single_winner_haircut_le', 'TypedResolveWinnerWitness.concrete_nonzero_debt_haircut_witness', 'TypedResolveWinnerWitness.concrete_zero_debt_full_payout_witness', 'TypedWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain', 'TypedWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain', 'TypedWinnerFrontedMultiLegDirectChain.winner_fronted_multiLeg_op23_op7_direct_chain', 'TypedWinnerFrontedMultiLegOp23.op23_oracleAmm_close_both_sides_commit_step', 'TypedWinnerFrontedMultiLegOp23Core.op23_dispatch_both_sides', 'TypedWinnerFrontedMultiLegSetup.op7_multiLeg_step_from_realized', 'TypedWinnerFrontedMultiLegShortWitness.winner_fronted_multiLeg_short_partial_withdraw_witness', 'TypedWinnerFrontedMultiLegWitness.winner_fronted_multiLeg_long_partial_withdraw_witness', 'TypedWinnerFrontedWitness.fOwnerW_onCurve', 'TypedWinnerFrontedWitness.winner_fronted_op23_op10_op7_concrete_witness', 'TypedWinnerPayoutChain.winner_open_close_realise_withdraw_exact_payout'], 'S09 wind-down / outage exits': ['TypedClearDeadLegFresh.core_dispatch_clearDeadLeg_shortfall_siblings_fresh', 'TypedClearDeadLegFresh.handleClearDeadLeg_shortfall_siblings_fresh', 'TypedClearDeadLegFreshWitness.handleClearDeadLeg_shortfall_siblings_fresh_witness', 'TypedCloseAccountExists.closeAccount_concrete_witness', 'TypedCloseAccountExists.handleCloseAccount_guard_spec', 'TypedCloseAccountExists.op19_closeAccount_dispatch_exists', 'TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists', 'TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonlosing', 'TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonzero_oi', 'TypedGeneralLiveness.op17_claimResolved_final_sweep', 'TypedGeneralLiveness.op7_withdraw_open_leg_stale_oracle', 'TypedMultiMarketOutageExit.multiMarket_withdraw_stale_sibling_ok', 'TypedMultiMarketOutageExit.op10_refreshLeg_constructive', 'TypedMultiMarketOutageExit.op7_withdraw_open_constructive', 'TypedOutageExit.constructive_outage_exit_claim_to_withdraw', 'TypedOutageExit.constructive_outage_exit_two_portfolio_full', 'TypedOutageExit.op7_withdraw_constructive', 'TypedWindDownAndLiveness.op10_probeBankrupt_constructive', 'TypedWindDownAndLiveness.op14_startWindDown_constructive', 'TypedWindDownAndLiveness.op16_resolveMarket_constructive', 'TypedWindDownAndLiveness.op17_claimResolved_constructive', 'TypedWindDownClearClaim.winddown_drain_resolve_same_claimants', 'TypedWindDownComplete.claim_step', 'TypedWindDownComplete.winddown_settled_zero_oi_clear_sequence', 'TypedWindDownComplete.winddown_zero_oi_exit_claim_prefix', 'TypedWindDownFlatClaimantWitness.witness_flat_claimant_winddown_resolve_claim', 'TypedWindDownGenesisFull.winddown_composed_exit_from_genesis_book', 'TypedWindDownLosingComplete.drain_mixed_oi_zero', 'TypedWindDownLosingComplete.winddown_mixed_drain_resolve_claim', 'TypedWindDownLosingComplete.winddown_three_leg_mixed_sibling_witness', 'TypedWindDownLosingLeg.op10_probeBankrupt_winddown_constructive', 'TypedWindDownLosingLeg.op10_refreshLeg_winddown_zero_shortfall_constructive', 'TypedWindDownLosingLeg.probe_and_clear_losing_step', 'TypedWindDownMulti.probeBankrupt_sequence_marks_all_bankrupt_legs', 'TypedWindDownMulti.winddown_all_claimants_rounding_bound', 'TypedWindDownMulti.winddown_zero_oi_exit_all_claimants', 'TypedWindDownReachablePlan.reachable_winddown_composed_exit_from_genesis', 'TypedWindDownTrace.op13_clearDeadLeg_constructive'], 'S10 flat exit / genesis / owner NI / multi-DEX': ['TypedComposition.bounty_not_claimable', 'TypedComposition.no_unauthorized_outflow', 'TypedComposition.programAgaveTrace_vault_never_insolvent', 'TypedComposition.vault_never_insolvent', 'TypedCoreCpiDischarge.core_dispatch_withdrawCollateral', 'TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end', 'TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end', 'TypedCoreCpiDischarge.handleWithdrawK_end_to_end', 'TypedCoreCpiDischarge.handleWithdraw_end_to_end', 'TypedCoreNiTrade.liquidate_preserves_flat_nondelegated', 'TypedCoreNiTrade.tradeWithMatcher_preserves_flat_nondelegated', 'TypedCoreNoninterference.initPortfolio_preserves_flat_nondelegated', 'TypedCoreOwnerScopedNi.core_unconditional_flat_withdraw_with_owner_other_txs', 'TypedCoreUnconditionalExit.core_dispatch_preserves_flat_nondelegated', 'TypedFrozenAndGenesis.compiled_initPool_binds_cooldown_seed', 'TypedGenesisFlatExit.core_unconditional_flat_withdraw_from_genesis', 'TypedGenesisNonFlatExits.ins_delayed_request_and_withdraw_from_genesis', 'TypedGenesisNonFlatExits.op7_withdraw_open_multiLeg_from_genesis', 'TypedMigrationBounty.bounty_ins_resolved_front_zero', 'TypedMigrationBounty.bounty_pv_sequential_redemptions', 'TypedMultiDexIsolation.multiDex_other_dex_preserves_world', 'TypedMultiDexUnscopedExit.multiDex_core_flat_withdraw_from_genesis', 'TypedMultiDexUnscopedExit.multiDex_portfolio_le_vault_from_genesis', 'TypedOpenOwnerScopedHistory.open_owner_scoped_history_delta', 'TypedOpenOwnerScopedNi.oracle_funding_and_snap_rule', 'TypedSimpleWire.closeAccount_pres', 'TypedWithdrawOpenMultiLeg.op7_withdraw_open_multiLeg_live_constructive', 'TypedWithdrawOpenMultiLeg.op7_withdraw_two_leg_live_witness'], 'S11 oracle-field frame': ['TypedOracleFieldFrameFinal.dispatchFrame', 'TypedOracleTradeIdK.dmp_frozen_of_oracleEq'], 'S12 Token-2022 chain preservation (#180)': ['TypedToken2022Chain.DmpLift.caseA_pre', 'TypedToken2022Chain.DmpLift.core', 'TypedToken2022Chain.DmpLift.dexKey_ne', 'TypedToken2022Chain.DmpLift.dexOut', 'TypedToken2022Chain.DmpLift.dmp_stepFacts', 'TypedToken2022Chain.DmpLift.frozen_out', 'TypedToken2022Chain.DmpLift.magic_ne_closed', 'TypedToken2022Chain.DmpLift.uPred_old', 'TypedToken2022Chain.DmpLift.vault_kept', 'TypedToken2022Chain.LiquidationLift.core', 'TypedToken2022Chain.LiquidationLift.fee_stage', 'TypedToken2022Chain.NonVacuity.genesis_inv', 'TypedToken2022Chain.NonVacuity.genesis_step', 'TypedToken2022Chain.NonVacuity.preparation_runtime', 'TypedToken2022Chain.NonVacuity.test92_genesis_thaw_core_witness', 'TypedToken2022Chain.RecordLift.closeAccount_default', 'TypedToken2022Chain.RecordLift.core_checkSysProg_ok', 'TypedToken2022Chain.RecordLift.createMarket_default', 'TypedToken2022Chain.RecordLift.handleTradeWithMatcher_core_spec', 'TypedToken2022Chain.RecordLift.initDex_token2022', 'TypedToken2022Chain.RecordLift.lifecycle', 'TypedToken2022Chain.RecordLift.op23_tail', 'TypedToken2022Chain.RecordLift.resolveMarket_default', 'TypedToken2022Chain.RecordLift.stepFacts_core', 'TypedToken2022Chain.RecordLift.trade', 'TypedToken2022Chain.RecordLift.tradeWithMatcher', 'TypedToken2022Chain.RecordLift.updateOracle_default', 'TypedToken2022Chain.RecordLift.vault', 'TypedToken2022Chain.token2022_accts_eq_preserves_globalInv', 'TypedToken2022Chain.token2022_core_preserves_globalInv', 'TypedToken2022Chain.token2022_external_preserves_globalInv', 'TypedToken2022Chain.token2022_foreign_preserves_globalInv', 'TypedToken2022Chain.token2022_initPortfolio_preserves_globalInv', 'TypedToken2022Chain.token2022_setPortfolioMatcher_preserves_globalInv', 'TypedToken2022Chain.token2022_startWindDown_preserves_globalInv', 'TypedToken2022Chain.token2022_step_preserves_globalInv', 'TypedToken2022Chain.token2022_trace_preserves_globalInv', 'TypedTokenOwnerPin.InvocationOwnerPin.classic', 'TypedTokenOwnerPin.OwnerPin.classic', 'TypedTokenOwnerPin.checkDexVaultAndMint_accounts_ownerPin', 'TypedTokenOwnerPin.checkDexVaultAndMint_classic', 'TypedTokenOwnerPin.checkDexVaultAndMint_ownerPin', 'TypedTokenOwnerPin.companion_coreCpi_ownerPin', 'TypedTokenOwnerPin.companion_linkedCore_ownerPin', 'TypedTokenOwnerPin.core_and_companion_spl_transfer_ownerPin', 'TypedTokenOwnerPin.core_claimReward_ownerPin', 'TypedTokenOwnerPin.core_depositBuffer_ownerPin', 'TypedTokenOwnerPin.core_depositInsurance_ownerPin', 'TypedTokenOwnerPin.core_deposit_ownerPin', 'TypedTokenOwnerPin.core_liquidate_ownerPin', 'TypedTokenOwnerPin.core_spl_transfer_ownerPin', 'TypedTokenOwnerPin.core_withdrawBuffer_ownerPin', 'TypedTokenOwnerPin.core_withdrawInsurance_ownerPin', 'TypedTokenOwnerPin.core_withdraw_ownerPin', 'TypedTokenOwnerPin.initializedTokenAccount_owner', 'TypedTokenOwnerPin.percolatorVault_insurance_reward_transfer_ownerPin', 'TypedTokenOwnerPin.reward_claimQuote_ownerPin', 'TypedTokenOwnerPin.reward_init_ownerPin', 'TypedTokenOwnerPin.reward_init_targets_ownerPin', 'TypedTokenOwnerPin.reward_settleEpoch_burn_ownerPin', 'TypedTokenOwnerPin.reward_settleEpoch_ownerPin', 'TypedTokenOwnerPin.reward_startEpoch_ownerPin', 'TypedTokenOwnerPin.reward_submitBid_ownerPin'], 'S13 governance / incentives traces': ['TypedCertifiedGovernanceModule.certified_governanceModule_unlock_liveness', 'TypedCertifiedIncentivesModule.certified_incentivesModule_reachable_claim_liveness', 'TypedGovPropAuthTrace.compiled_gov_trace_proposal_passed_authorized', 'TypedGovPropAuthTrace.compiled_gov_trace_veto_is_terminal', 'TypedGovSafetyTrace.compiled_gov_dispatch_owner_only_decrease_or_close', 'TypedGovSafetyTrace.compiled_gov_trace_escrow_solvency', 'TypedGovSafetyTrace.compiled_gov_trace_projects_to_escrowTrace', 'TypedGovUnlockStory.gov_lock_vote_wait_unlock_liveness', 'TypedIncClaimStory.inc_two_lp_claim_liveness_story', 'TypedIncClaimWitness.inc_two_lp_claim_liveness_witness', 'TypedIncDispatchStep.compiled_inc_dispatch_cross_user_non_interference', 'TypedIncDispatchStep.compiled_inc_trace_mint_cap_and_supply', 'TypedIncSafetyTrace.compiled_inc_trace_projects_to_claimTrace', 'TypedIncSafetyTrace.compiled_inc_trace_projects_to_targetClaimTrace', 'TypedIncentivesGenesisSpecs.incentives_genesis_sole_submitter_payout'], 'S14 reward claims / epoch liveness': ['TypedCertifiedRewardModule.certified_rewardModule_claim_payment_exists', 'TypedRewardAccountDbOpPres.verifiedRewardDbTrace_claimQuote_liveness', 'TypedRewardAccountDbOpPres.verifiedRewardDbTrace_preserves_inv', 'TypedRewardAccountDbOpPres.verifiedRewardDbTrace_settleEpoch_liveness_wsol_sink', 'TypedRewardBurnReachable.completeRewardDbTrace_claimQuote_liveness', 'TypedRewardBurnReachable.completeRewardDbTrace_settleEpoch_liveness_spl_burn', 'TypedRewardClaimExists.handleClaimQuote_closed_no_post', 'TypedRewardClaimExists.handleClaimQuote_unsettled_no_post', 'TypedRewardClaimTail.claimTail_zero_succeeds', 'TypedRewardClaimTail.handleClaimQuote_exists', 'TypedRewardClaimTail.reward_claim_quote_liveness_and_solvency', 'TypedRewardDbOp1Tail.startEpochTail_tight', 'TypedRewardDbOp4Dust.dustStep_spec', 'TypedRewardExitLiveness.reward_claims_solvent', 'TypedRewardExitLiveness.reward_epoch_conserved', 'TypedRewardExitLiveness.reward_resolved_submin_zero_virt_clears', 'TypedRewardFullTrace.compiled_bid_measured_credit', 'TypedRewardOpenTrace.openRewardDbTrace_claimQuote_liveness', 'TypedRewardOpenWitness.wStart_exec', 'TypedRewardOpenWitnessFull.openRewardDbTrace_full_lifecycle_witness', 'TypedRewardSettleAndTrace.handleSettleEpoch_exists', 'TypedRewardSettleAndTrace.reward_settleEpoch_dispatch_exists', 'TypedRewardSinkReachable.completeRewardDbTrace_settleEpoch_liveness_wsol_sink'], 'S15 companion matcher strengthening': ['TypedCompanionStrengthened.ewmaAfterHoursBanded_exact', 'TypedCompanionStrengthened.ewmaAfterHoursPrice_exact', 'TypedCompanionStrengthened.ewmaOracle_crank_binds_horizon_and_cpi_price', 'TypedCompanionStrengthened.ewmaOracle_crank_preserves_band_from_input', 'TypedCompanionStrengthened.ewmaOracle_crank_readback', 'TypedCompanionStrengthened.ewmaOracle_init_binds_evBudget_and_state', 'TypedCompanionStrengthened.ewmaOracle_updateOracle_cpi_builder', 'TypedCompanionStrengthened.limitMatcher_oco_sync_reduces_sibling', 'TypedCompanionStrengthened.limitMatcher_place_and_cancel_require_owner_signer', 'TypedCompanionStrengthened.matcher_match_binds_allowed_and_notional_spread', 'TypedCompanionStrengthened.oracleAmm_match_enforces_paused_allowed_and_caps', 'TypedCompanionStrengthened.placeOrder_clears_triggered_flag', 'TypedCompanionStrengthened.tryFillOrderSlot_latched_stop_fills_after_retrace', 'TypedCompanionStrengthened.tryFillOrderSlot_partial_stop_latches_triggered'], 'S16 certified ELF entrypoint': ['TypedEntrypointDispatch.core_entrypoint_exit_exists', 'TypedEntrypointDispatch.core_entrypoint_noninterference', 'TypedEntrypointDispatch.core_entrypoint_protocol', 'TypedEntrypointDispatch.entry_ok_iff', 'TypedEntrypointDispatch.entry_opcode_iff', 'TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists', 'TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists', 'TypedEntrypointDispatch.vault_request_delayed_exists', 'TypedEntrypointDispatch.vault_withdraw_delayed_exists'], 'S99 other': ['TypedCancelRequeue.ins_cancel_request_exists', 'TypedCancelRequeue.ins_cancel_requeue_cap_growth', 'TypedCancelRequeue.vault_cancel_request_exists', 'TypedCancelRequeue.vault_cancel_requeue_cap_growth']}
for _st, _rows in _CA1R.items():
    for _old in _rows:
        _prior = [r for r in R if r[0] == V + _old]
        _hist = (" || history: " + _prior[-1][2] + ": " + _prior[-1][3][:300]) if _prior else ""
        if _old in _CA1S:
            _n, _v, _why = _CA1S[_old]
            add(_old, _n, _v, _why + _hist)
        else:
            add(_old, [], "WEAKER", "ca1d7ab REMOVED, story %s: " % _st + _CA1[_st] +
                ". Gap refs: PROOFS.md section 8 (G1 WaveHandlers undischarged, G2 RefinesStep undischarged, G3 no compiled forward existence, G4/G5, G6). Draft: proof-ledger/REVIEW-ca1d7ab.md" + _hist)

# ca1d7ab: unpinned rows whose consumer / macro-declared theorem was deleted (checker cannot see this for news=[] rows)
_CA1U = {
 "TypedOp23SettledCloseLongCor.dispatch_oracleAmm_close_long_mode1_settled_exists": "S04 trader reduce/close off-mark + Op23 matcher (#199)",
 "TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive": "S09 wind-down / outage exits",
}
for _h in ["CounterTrade.FinancialEffect.trans", "CounterTrade.core_top", "CounterTrade.financial_stack", "CounterTrade.md_dispatch",
           "CounterTrade.netted_top", "CounterTrade.settleDelta", "CounterTrade.trade_md"]:
    _CA1U["TypedBufferShortfallAccounting." + _h] = "S06 buffer-charge provenance (#178/#182)"
for _h in ["DmpLift.uPred_empty", "DmpLift.uPred_lam", "DmpLift.uPred_post", "LiquidationLift.FeeStage.agree6", "LiquidationLift.size_le"]:
    _CA1U["TypedToken2022Chain." + _h] = "S12 Token-2022 chain preservation (#180)"
for _old, _st in _CA1U.items():
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, [], "WEAKER", "ca1d7ab REMOVED (unpinned row: its macro-declared theorem / the compiled theorems it was a helper of are deleted), story %s: " % _st
        + _CA1[_st] + ". Draft: proof-ledger/REVIEW-ca1d7ab.md" + ((" || history: " + _prior[-1][2] + ": " + _prior[-1][3][:300]) if _prior else ""))

# ---------------- ca1d7ab..7e4c2cf (Astra P0/P1 closures; lean-svm pin 24dcb46 -> 135e3a8 Agave CPI parity) ----------------
_n7e4 = {
 "ins": "7e4c2cf: re-proved against lean-svm 135e3a8 (Agave CPI parity). The withdraw gate (withdrawGate%) / CombinedInsStep.modWithdraw "
        "gain the premise `0 < withdrawPayoutNat ... -> accCallerWritable s mkt = true` (a positive payout's Core CPI writes the market, "
        "which under the new CPI parity must be writable in the caller - a real Agave tx that omits it fails), and the exact payout is "
        "now spelled `payout = withdrawPayoutNat s pool receipt mkt ix cashOff` whose body is the old `if dly = 0 then mulDivNat burn I S "
        "else min (mulDivNat burn I S) (mulDivNat burn xCap pend)` verbatim. InsDepositLayoutOk gains mktCallerWritable for the same "
        "reason. WEAKER per owner (2026-12-16 file issues against any weaknesses): premise mirrors the runtime CPI rule but is not derived from `run` in-tree -> filed percolator-lean #201",
 "core": "7e4c2cf: TypedChainGlobalInvAt gains `vA.splCloseAuthOpt = 0` (vault close authority unset) - a strictly stronger invariant in "
         "both premise and conclusion of the (still WaveHandlers-conditional) chain step; no weakening",
 "coll": "7e4c2cf: statement unchanged; VaultPost body unchanged (a trailing `export` captured by the parser)",
 "liq": "7e4c2cf: STRONGER - healthy_position_immune_to_liquidation's health hypothesis now quantifies only over runs whose target leg is "
        "the one findLegLoop selects (Selected) and whose bankrupt flag is read from the instruction, i.e. a weaker hypothesis for the same "
        "conclusion (handleLiquidate cannot return .ok)",
}
def _kind(o):
    if "Insurance" in o or "InsSlippage" in o: return "ins"
    if "CertifiedCore" in o: return "core"
    if "VaultSpecs" in o: return "coll"
    return "liq"
for _old in ['TypedCertifiedCore.certified_core_chain_step_preserves_globalInv', 'TypedCoreExactRules.handleLiquidate_rejects_healthy_victim', 'TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer', 'TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace', 'TypedInsuranceSpecs.compiled_buffer_pool_withdraw_cpi_op25', 'TypedInsuranceSpecs.compiled_deposit_minShares_and_latest_startSlot', 'TypedInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep', 'TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer', 'TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay', 'TypedInsuranceSpecs.compiled_withdraw_consumes_pending', 'TypedInsuranceSpecs.compiled_withdraw_exact_payout', 'TypedInsuranceSpecs.compiled_withdraw_timer_gate', 'TypedInsuranceSpecs.withdraw_exact_payout_nonzero', 'TypedVaultSpecs.handleDepositCollateral_complete', 'TypedVaultSpecs.handleDepositCollateral_spec', 'TypedVaultSpecs.handleWithdrawCollateral_spec']:
    _prior = [r for r in R if r[0] == V + _old]
    _k = _kind(_old)
    if _prior:
        _o, _news, _v, _r = _prior[-1]
        add(_old, _news, "STRONGER" if _k == "liq" else ("WEAKER" if _k == "ins" else _v), _r[:600] + " || " + _n7e4[_k])
    else:
        add(_old, [_old], "WEAKER" if _k == "ins" else "EQUIVALENT", _n7e4[_k])

# ---------------- 8e8e9c3 / 16e649a (#200/#176 leaf sets: 12 Promise* leaves) ----------------
_R16 = [
 ("TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced", ["PromiseCompBackwardSafety.handleWithdrawK_minPayout_enforced"], "STRONGER",
  "8e8e9c3 RESTORED (#200 S01): compiled backward, no premise beyond the successful handleWithdrawK run (old also required ix.len = 17); "
  "conclusion pins the parsed accounts, the cooldown/exit-cap/live-payout computation and `minPayout <= payout` for the transferred payout"),
 ("TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity", ["PromiseCompBackwardSafety.handleWithdrawVault_payout_le_spot_equity"], "STRONGER",
  "8e8e9c3 RESTORED (#200 S03): compiled backward over handleWithdrawVault with only a stack-room premise (old needed the full "
  "WithdrawSafety/HdrN layout contract); concludes cap = equity of the spot-aligned NAV load, live = burn*equity/shares, payout <= equity, "
  "payout <= live, and the exact share burn / receipt update / Core CPI tail"),
 ("TypedWithdrawQueueNiAgave.pvWithdraw_requires_owner_signer", ["PromiseCompBackwardSafety.pvWithdraw_requires_owner_signer"], "EQUIVALENT",
  "8e8e9c3 RESTORED (#200 S03): handler-level: a successful handleWithdrawVault had the receipt's recorded owner as a signer "
  "(signer flag set, receipt owned by the program, magic, receipt.vault / receipt.owner bound)"),
 ("TypedWithdrawQueueNiAgave.pvDeposit_requires_owner_signer", ["PromiseCompBackwardSafety.pvDeposit_requires_owner_signer"], "EQUIVALENT",
  "8e8e9c3 RESTORED (#200 S03): handler-level owner-signer requirement for vault Op 2"),
 ("TypedWithdrawQueueNiAgave.pvCancel_requires_owner_signer", ["PromiseCompBackwardSafety.pvCancel_requires_owner_signer"], "EQUIVALENT",
  "8e8e9c3 RESTORED (#200 S03): handler-level owner-signer requirement for vault Op 6"),
 ("TypedCompanionStrengthened.limitMatcher_place_and_cancel_require_owner_signer",
  ["TypedEwmaAndOcoSpecs.limitMatcher_oco_cancel_clears_slot", "PromiseCompBackwardSafety.limitMatcher_cancelAll_requires_owner_signer"], "EQUIVALENT",
  "8e8e9c3 RESTORED (#200 S15): the three owner operations are covered by limitMatcher_place_requires_owner_signer (kept), "
  "limitMatcher_oco_cancel_clears_slot (cancel: signer + book owner) and the new limitMatcher_cancelAll_requires_owner_signer"),
 ("TypedWindDownAndLiveness.op14_startWindDown_constructive", ["PromiseCoreWindDownCranksFwd.op14_startWindDown_constructive"], "EQUIVALENT",
  "8e8e9c3 RESTORED (#200 S09): compiled FORWARD Core.dispatch Op 14 existence from the same market facts (owned, sized, magic, ACTIVE, "
  "oracle stale) plus a LocalTxSetup for the transaction; also yields the AgavePolicy step and the exact WINDDOWN market record"),
 ("TypedWindDownAndLiveness.op16_resolveMarket_constructive", ["PromiseCoreWindDownOpsFwd.op16_resolveMarket_constructive"], "EQUIVALENT",
  "8e8e9c3 RESTORED (#200 S09): compiled FORWARD Core.dispatch Op 16 existence on a drained WINDDOWN market (zero OI/raw basis/legs)"),
 ("TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists", ["PromiseCoreWindDownCranksFwd.op19_closeAccount_constructive"], "EQUIVALENT",
  "8e8e9c3 RESTORED (#200 S09): compiled FORWARD Core.dispatch Op 19 for an emptied flat portfolio signed by its owner"),
 ("TypedCloseAccountExists.op19_closeAccount_dispatch_exists", ["PromiseCoreWindDownCranksFwd.op19_closeAccount_constructive"], "EQUIVALENT",
  "8e8e9c3 RESTORED (#200 S09): compiled FORWARD Core.dispatch Op 19 for an emptied flat portfolio signed by its owner"),
]
for _old, _new, _v, _why in _R16:
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, _new, _v, _why + ((" || history: " + _prior[-1][2] + ": " + _prior[-1][3][:250]) if _prior else ""))
_prior = [r for r in R if r[0] == V + "TypedTradeAndLiqSpecs.handleClaimResolved_spec"]
add("TypedTradeAndLiqSpecs.handleClaimResolved_spec", [], "WEAKER",
    "16e649a: handleClaimResolved_spec now states facts at the parsed entry state (findLegLoop-selected leg, RESOLVED, flat, rawBasis 0) and, "
    "under PFrame/StackRoom, resolvedPayout <= realizedPool and exact capital credit post = pre + resolvedPayout (STRONGER on the payout). "
    "But it no longer states the kernel tail runs - Leg.set_posPnl(leg, 0), freeLegIfEmpty, sweepResolvedDust - so the posPnl reset "
    "that makes a second ClaimResolved pay nothing is no longer stated anywhere (also not in handleClaimResolved_exact_payout)"
    + ((" || history: " + _prior[-1][2] + ": " + _prior[-1][3][:250]) if _prior else ""))

# ---------------- 54a0a3c (#201 serialized-tx insurance/buffer specs; #202 ClaimResolved posPnl reset) ----------------
_TX = "PromiseInsuranceTxSpecs."
_AI = "AbstractInsuranceSpecs."
_W201 = ("54a0a3c #201 FIXED: PromiseInsuranceTxSpecs restates the spec on s = serializeTxWithCpi c metas signers txIx txPid cpi "
         "(premise AgaveTxBounds, the standing tx-validity premise of the other tx-level rows); the market's caller-writability is DERIVED "
         "from the handler's own isWritable checks + the market meta (marketWritable via accCallerWritable_iff_metaIsWritable), and "
         "linkedCalleeProgs = [] / cpiHandler = cpi are derived from serialization, so neither the accCallerWritable premise nor the link "
         "premise remains; remaining premises (market owner/len/magic/marketId, InsWithdrawLayoutOk, Core CPI contract) are the pre-7e4c2cf ones")
_R54 = [
 ("TypedInsuranceSpecs.compiled_withdraw_exact_payout", [_TX + "tx_withdraw_exact_payout"], "EQUIVALENT",
  _W201 + "; payout.toNat = withdrawPayoutNat s pool receipt mkt ix cashOff (same body: if dly = 0 then mulDivNat burn I S else "
  "min (mulDivNat burn I S) (mulDivNat burn xCap pend)), payout <= I, I' = I - payout, CPI invocation when payout > 0"),
 ("TypedInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep", [_TX + "tx_insWithdraw_refines_insPoolStep"], "EQUIVALENT",
  _W201 + "; same conclusion (burn/rSh/S facts, cooldown, payout bounds, I'/F'/S'/res', receipt shares, InsPoolStep + no-dilution) "
  "with CoreInsWithdrawCpiContract, kind 0"),
 ("TypedInsuranceSpecs.compiled_buffer_pool_withdraw_cpi_op25", [_TX + "tx_buffer_pool_withdraw_cpi_op25"], "EQUIVALENT",
  _W201 + "; kind 1 with CoreBufWithdrawCpiContract (abbrev = CoreWithdrawCpiContract .. IxOp.withdrawBuffer MktOff.buffer, the old "
  "inline contract), plus TAG_BUF_POOL != TAG_INS_POOL and the timer gate (tx_withdraw_timer_gate)"),
 ("TypedInsuranceSpecs.compiled_deposit_minShares_and_latest_startSlot", [_TX + "tx_insDeposit_refines_gen"], "STRONGER",
  _W201 + "; Deposit: tx_insDeposit_refines_gen concludes accCallerWritable txS market (derived) and, under LiquidityLayout (= "
  "InsDepositLayoutOk minus mktCallerWritable) + credit.contract (CoreInsDepositCpiContract for k = 0), startSlot = slot, shares = "
  "prior + minted, minShares = if prior = 0 then prior + minted else min oldMin (prior + minted) (so minShares <= newBal), plus pricing "
  "/ cash credit / totalShares facts; for both pool kinds (old: kind 0 only)"),
 ("TypedInsuranceSpecs.compiled_withdraw_timer_gate", [_AI + "compiled_withdraw_timer_gate", _TX + "tx_withdraw_timer_gate"], "EQUIVALENT",
  "54a0a3c: statement text identical to ca1d7ab (pairdiff: no S diff; only the unused scoped withdrawGate% macro in the section ctx "
  "moved). It is withdrawalRun.1, which never carried the accCallerWritable premise; the 7e4c2cf WEAKER (#201) was a blanket "
  "classification of the insurance cone, reversed here. tx twin tx_withdraw_timer_gate also added"),
 ("TypedInsuranceSpecs.compiled_withdraw_consumes_pending", [_AI + "compiled_withdraw_consumes_pending", _TX + "tx_withdraw_consumes_pending"], "EQUIVALENT",
  "54a0a3c: statement identical to ca1d7ab (only unused withdrawGate% ctx moved); withdrawalRun.2.2.2.1 premises are owner/len/magic/"
  "InsWithdrawLayoutOk (no writable field)/link/contract/delay - never carried the #201 premise; 7e4c2cf blanket WEAKER reversed. "
  "tx twin tx_withdraw_consumes_pending discharges link as well"),
 ("TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer", [_AI + "compiled_requestWithdraw_locks_timer"], "EQUIVALENT",
  "54a0a3c: statement identical to ca1d7ab (only unused withdrawGate% ctx moved); RequestWithdraw does no Core CPI and never had the "
  "accCallerWritable premise; 7e4c2cf blanket WEAKER (#201) reversed"),
 ("TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer", [_AI + "compiled_requestWithdraw_locks_timer"], "EQUIVALENT",
  "54a0a3c: same as TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer - no accCallerWritable premise ever; 7e4c2cf blanket WEAKER reversed"),
 ("TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay", [_AI + "compiled_requestWithdraw_requires_delay"], "EQUIVALENT",
  "54a0a3c: statement identical to ca1d7ab; projection of compiled_requestWithdraw_locks_timer, no #201 premise; 7e4c2cf blanket WEAKER reversed"),
 ("TypedInsuranceSpecs.withdraw_exact_payout_nonzero", [_AI + "withdraw_exact_payout_nonzero"], "EQUIVALENT",
  "54a0a3c: pure arithmetic lemma, statement identical to ca1d7ab; no state, no #201 premise; 7e4c2cf blanket WEAKER reversed"),
 ("TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace", [_AI + "combinedInsTrace_refines_insPoolTrace"], "WEAKER",
  "54a0a3c #201 NOT fixed for the trace: CombinedInsStep.modWithdraw still takes `writable : 0 < withdrawPayoutNat .. -> "
  "accCallerWritable s a.market = true` and modDeposit still takes InsDepositLayoutOk (with mktCallerWritable); no tx-level "
  "CombinedInsStep/Trace was added (PromiseInsuranceTxSpecs has handler specs only). Per step the field is derivable via "
  "tx_withdraw_mktCallerWritable + InsLiquidityAccounts.Parsed.unique, but nothing in-tree composes it (consumer "
  "PromiseInsuranceLp.ins_lp_share_conservation_compiled and ins_delayed_withdraw_pays_at_most_cap_compiled keep the premise)"),
 ("TypedTradeAndLiqSpecs.handleClaimResolved_spec",
  ["TypedTradeAndLiqSpecs.handleClaimResolved_spec", "PromiseCoreBackwardSafety.handleClaimResolved_exact_payout"], "EQUIVALENT",
  "54a0a3c #202 FIXED: handleClaimResolved_spec (and handleClaimResolved_exact_payout) now conclude, under PFrame dex mkt pfl + "
  "StackRoom parsed 8 (the same layout premise as the exact capital credit), (legAt post pfl i).posPnl = 0 and resolvedPayout "
  "(Market.read post mkt) (legAt post pfl i) = 0 for the findLegLoop-selected claimed leg i, i.e. a second ClaimResolved on the same "
  "leg pays 0; proof goes through Leg.set_posPnl 0 / freeLegIfEmpty_spec / sweepResolvedDust_preserves_pfl (now keeps all 8 legs). "
  "EQUIVALENT (not STRONGER): the old statement exposed the set_posPnl 0 -> freeLegIfEmpty -> sweep tail without a layout premise; "
  "the post-state fact needs PFrame either way. Single-run post-state fact; no composed two-claim theorem"),
]
for _old, _new, _v, _why in _R54:
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, _new, _v, _why + ((" || history: " + _prior[-1][2] + ": " + _prior[-1][3][:250]) if _prior else ""))

# ---------------- 128902b / 77c3989 (Batch 2: 26 Promise* leaves; #201 trace level) ----------------
_R77 = [
 ("TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace", ["AbstractInsuranceSpecs.combinedInsTrace_refines_insPoolTrace"], "EQUIVALENT",
  "77c3989 #201 CLOSED at trace level: CombinedInsStep moved to AbstractInsuranceSpecsTrace; modDeposit/modWithdraw now take "
  "s = serializeTxWithCpi .. + AgaveTxBounds and NO accCallerWritable / mktCallerWritable (modDeposit layout is LiquidityLayout, "
  "writability derived via tx_insDeposit_refines_gen; modWithdraw via tx_insWithdraw_refines_insPoolStep) and no stack/link premises; "
  "conclusion InsPoolTrace unchanged; coreMktStep still takes MktInsStepLaw (G5, unchanged since ca1d7ab). Consumers "
  "PromiseInsuranceLp.ins_lp_share_conservation_compiled / ins_delayed_withdraw_pays_at_most_cap_compiled likewise premise-free"),
 ("TypedInsCancelExists.ins_cancel_dispatch_exists", ["PromiseInsBufDelayedExitFwd.ins_buf_cancel_exists"], "STRONGER",
  "128902b RESTORED (#200 S01/S02): compiled FORWARD CancelWithdraw as a committed ExitStep of InsuranceModule.dispatch over any chain + "
  "LocalTxSetup; premises are the chain-level forms of InsCancelHyps (tag 5, receipt owned/sized/magic, receipt.owner = signer) with "
  "the stack/layout/writable facts derived; conclusion: committed receipt = old with pending/unlock/requestSlot/exitCap := 0 and "
  "startSlot := slot (shares kept), stronger than the old pre-commit InsCancelPost"),
]
for _old, _new, _v, _why in _R77:
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, _new, _v, _why + ((" || history: " + _prior[-1][2] + ": " + _prior[-1][3][:250]) if _prior else ""))
# rows where Batch 2 has only a PARTIAL counterpart: keep WEAKER, append the note
_P77 = {
 "TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists": "128902b PARTIAL: ins_buf_request_withdraw_exists (forward, committed, both kinds) requires RequestReady incl. a LIVE bound market (mktOwn = core, magic, marketId); old ReqHyps also covered a dead/closed market (cap 0 branch) -> narrowed",
 "TypedCancelRequeue.ins_cancel_request_exists": "128902b PARTIAL: ins_buf_cancel_and_rerequest_exists needs RequestReady (live market) - same narrowing as request",
 "TypedCancelRequeue.vault_cancel_request_exists": "128902b PARTIAL: vault_cancel_and_rerequest_exists needs FlatNav (vault portfolio with no active leg, zero IM); old covered an open vault portfolio over mkts (FreshHypN)",
 "TypedVaultCancelExists.vault_cancel_dispatch_exists": "128902b PARTIAL: vault_cancel_withdraw_exists (committed ExitStep) concludes pending = 0 and totalPending -= pending, but no longer states requestSlot/unlock/exitCap = 0 or startSlot := slot",
 "TypedEntrypointDispatch.vault_request_delayed_exists": "128902b PARTIAL: vault_request_withdraw_exists requires FlatNav (flat vault portfolio); old covered an open portfolio over mkts",
 "TypedVaultWithdrawFull.handleRequestWithdrawVault_delayed_exists": "128902b PARTIAL: vault_request_withdraw_exists requires FlatNav (flat vault portfolio)",
 "TypedReduceOnlyOffMark.tradeCore_mode1_offMark_exists": "128902b PARTIAL (#199): core_dispatch_bilateral_reduce_close_exists / tradeCore_close_fwd prove the mode-1 off-mark close at dispatch level but FULL close of both legs only, settled legs, unreduced sides; old kernel theorem covered partial closes (qty < rawBasis)",
 "TypedOracleFieldFrameFinal.dispatchFrame": "128902b PARTIAL (#139): core_dispatch_oracle_field_frame_20 covers 20 ops but excludes op 12 Liquidate (old covered every op except CreateMarket/UpdateOracle)",
 "TypedBufferShortfallAccounting.nonbankrupt_ops_never_charge_buffer": "128902b PARTIAL (#178/#182): core_dispatch_nonbankrupt_preserves_buffer_20 / _cumBadDebtPaid_20 cover refresh/trade/matcher with no Inv premise but exclude op 12 Liquidate (old covered solvent mode-1 liquidation)",
}
for _old, _note in _P77.items():
    _prior = [r for r in R if r[0] == V + _old]
    assert _prior, _old
    _o, _n, _v, _r = _prior[-1]
    add(_old, [x.replace(V, "") for x in _n], _v, _note + " || " + _r[:600])

# ---------------- 0da44a2 / 7872a27 (Batch 3: WaveHandlers 21/21, #203 consolidation) ----------------
_MV787 = ["TypedInsuranceSpecs." + n for n in [
  "combinedInsTrace_refines_insPoolTrace", "compiled_buffer_pool_withdraw_cpi_op25", "compiled_cancelWithdraw_resets_start_slot",
  "compiled_deposit_binds_marketId", "compiled_deposit_minShares_and_latest_startSlot", "compiled_deposit_pricing_and_cpi",
  "compiled_insDeposit_refines_insPoolStep", "compiled_insWithdraw_refines_insPoolStep", "compiled_requestWithdraw_live_binds_marketId",
  "compiled_requestWithdraw_locks_timer", "compiled_requestWithdraw_requires_delay", "compiled_withdraw_consumes_pending",
  "compiled_withdraw_exact_payout", "compiled_withdraw_timer_gate", "depositSpec_of_run",
  "insuranceModule_depositK_rejects_truncated_minShares", "insuranceModule_deposit_enforces_ix_len",
  "insuranceModule_initPool_enforces_rent_floor_168", "insuranceModule_requestWithdraw_mismatched_marketId_zero_cap",
  "withdraw_exact_payout_nonzero", "insuranceModule_withdrawK_payout_requires_live_matching_marketId"]] + [
  "TypedSimpleSpecs.handleCloseAccount_spec", "TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot",
  "TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer", "TypedCoreExactRules.computeMarginReq_exact",
  "TypedVaultSpecs.handleDepositCollateral_complete"]
_MOVED787 = {'TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace': 'AbstractInsuranceSpecs.combinedInsTrace_refines_insPoolTrace', 'TypedInsuranceSpecs.compiled_buffer_pool_withdraw_cpi_op25': 'AbstractInsuranceSpecs.compiled_buffer_pool_withdraw_cpi_op25', 'TypedInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot': 'AbstractInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot', 'TypedInsuranceSpecs.compiled_deposit_binds_marketId': 'AbstractInsuranceSpecs.compiled_deposit_binds_marketId', 'TypedInsuranceSpecs.compiled_deposit_minShares_and_latest_startSlot': 'AbstractInsuranceSpecs.compiled_deposit_minShares_and_latest_startSlot', 'TypedInsuranceSpecs.compiled_deposit_pricing_and_cpi': 'AbstractInsuranceSpecs.compiled_deposit_pricing_and_cpi', 'TypedInsuranceSpecs.compiled_insDeposit_refines_insPoolStep': 'AbstractInsuranceSpecs.compiled_insDeposit_refines_insPoolStep', 'TypedInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep': 'AbstractInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep', 'TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId': 'AbstractInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId', 'TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer': 'AbstractInsuranceSpecs.compiled_requestWithdraw_locks_timer', 'TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay': 'AbstractInsuranceSpecs.compiled_requestWithdraw_requires_delay', 'TypedInsuranceSpecs.compiled_withdraw_consumes_pending': 'AbstractInsuranceSpecs.compiled_withdraw_consumes_pending', 'TypedInsuranceSpecs.compiled_withdraw_exact_payout': 'AbstractInsuranceSpecs.compiled_withdraw_exact_payout', 'TypedInsuranceSpecs.compiled_withdraw_timer_gate': 'AbstractInsuranceSpecs.compiled_withdraw_timer_gate', 'TypedInsuranceSpecs.depositSpec_of_run': 'AbstractInsuranceSpecs.depositSpec_of_run', 'TypedSimpleSpecs.handleCloseAccount_spec': 'AbstractSimpleSpecs.handleCloseAccount_spec', 'TypedInsuranceSpecs.insuranceModule_depositK_rejects_truncated_minShares': 'AbstractInsuranceSpecs.insuranceModule_depositK_rejects_truncated_minShares', 'TypedInsuranceSpecs.insuranceModule_deposit_enforces_ix_len': 'AbstractInsuranceSpecs.insuranceModule_deposit_enforces_ix_len', 'TypedInsuranceSpecs.insuranceModule_initPool_enforces_rent_floor_168': 'AbstractInsuranceSpecs.insuranceModule_initPool_enforces_rent_floor_168', 'TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap': 'AbstractInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap', 'TypedInsuranceSpecs.withdraw_exact_payout_nonzero': 'AbstractInsuranceSpecs.withdraw_exact_payout_nonzero'}
_N787 = ("7872a27 re-review: #203 consolidation moved the theorem/its target into one file (AbstractInsuranceSpecs*, "
         "AbstractKernelSpecs*, AbstractSimpleSpecs*, AbstractVaultSpecs*); statement text identical (pairdiff: no S diff), every "
         "changed dep body identical (defcmp: withdrawPayoutNat, InsWithdrawLayoutOk, LiquidityLayout, inAccMem, STATUS_ACTIVE, minU, "
         "accSlotDisjointFrom, handleWithdraw); section ctx gained unused macros/notations only (the checker's ctx capture also "
         "picks a neighbouring section's include for withdrawK_payout; the theorem's own section is unchanged). "
         "handleDepositCollateral_complete: SplPostGen gains splCloseAuthOpt-preserved conjuncts in the conclusion (STRONGER)")
for _old in _MV787:
    _prior = [r for r in R if r[0] == V + _old]
    if _prior:
        _o, _n, _v, _r = _prior[-1]
        add(_old, [x.replace(V, "") for x in _n], _v, _r[:700] + " || " + _N787)
    else:
        add(_old, [_MOVED787.get(_old, _old)], "SAME-CONTENT-MOVED", _N787)
_WH = "PromiseCoreWaveHandlersLiq.core_wave_handlers"
_G1 = ("7872a27 RESTORED (#200 G1): core_wave_handlers (w : TypedWorld) : WaveHandlers w is proved with no hypothesis (all 21 "
       "HandlerPres incl. Liquidate modes 0/1 and fee paths; HandlerPres / StepFacts / WaveHandlers / TypedChainTrace definitions "
       "byte-identical to 77c3989), so the WaveHandlers-parametrised trace theorem instantiated at core_wave_handlers w has exactly "
       "the old statement (TypedChainTrace w log c0 cN, w.Inv c0)")
_R787 = [
 ("TypedComposition.no_unauthorized_outflow", ["PromiseCoreWaveHandlersLiq.core_compiled_trace_no_unauthorized_outflow"], "EQUIVALENT", _G1),
 ("TypedComposition.vault_never_insolvent", ["TypedChainComposition.typedChainTrace_vault_never_insolvent", _WH], "EQUIVALENT", _G1),
 ("TypedComposition.bounty_not_claimable", ["TypedChainComposition.typedChainTrace_bounty_not_claimable", _WH], "EQUIVALENT", _G1),
 ("TypedComposition.programAgaveTrace_vault_never_insolvent",
  ["TypedChainComposition.programAgaveTrace_preserves_globalInv", "TypedChainComposition.typedChainTrace_vault_never_insolvent", _WH],
  "EQUIVALENT", _G1 + "; the AgaveTrace form goes through TypedChainTrace.of_programAgaveTrace (as programAgaveTrace_preserves_globalInv does)"),
 ("TypedVaultCancelExists.vault_cancel_dispatch_exists", ["PromiseVaultDelayedExitFwd.vault_cancel_withdraw_exists"], "STRONGER",
  "7872a27 RESTORED (#200 S03/S99): committed ExitStep of PercolatorVault.dispatch; premises = chain forms of VaultCancelHyps "
  "(Bound: owners/sizes/magics/receipt.vault/receipt.owner; pend <= totalPending = old pendLe); conclusion: committed receipt = "
  "cancelled r slot (pending/requestSlot/unlock/exitCap := 0, startSlot := slot, shares kept, accrual stamped) and vault = old with "
  "totalPending -= pending - all VaultCancelPost fields, on the committed chain"),
 ("TypedWindDownTrace.op13_clearDeadLeg_constructive", ["PromiseCoreCranksFwd.op13_clearDeadLeg_constructive"], "EQUIVALENT",
  "7872a27 RESTORED (#200 S09): compiled forward Op 13 on any chain + LocalTxSetup; same scope as the old theorem (settled open "
  "leg, zero OI on its side, active or wind-down market, first matching slot, fits bundled as SyncFits), committed readback "
  "clearedMkt / closedHdr / zeroed leg; signer list generalised from [] to any P.Signed"),
 ("TypedWindDownAndLiveness.op17_claimResolved_constructive", ["PromiseCoreCranksFwd.op17_claimResolved_constructive"], "EQUIVALENT",
  "7872a27 RESTORED (#200 S09): compiled forward Op 17 for a flat winner of a resolved market; same scope as the old theorem "
  "(payout fits/funded, posPnl < totalPosPnl so the sweep is a no-op: ClaimFits), committed capital += resolvedPayout and the leg "
  "released with posPnl := 0"),
]
for _old, _new, _v, _why in _R787:
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, _new, _v, _why + ((" || history: " + _prior[-1][2] + ": " + _prior[-1][3][:250]) if _prior else ""))

# ---------------- cacac83..f8be70e (#219 cuts 1-4, #206 G5/G6, #218 stutter, G2 OpContractAuto; lean-svm 7dc0f93->3a06576) ----------------
# Review: proof-ledger/REVIEW-fc374b5.md (covers f8be70e and fc374b5). Program source unchanged; lean-svm bump is additive (OpContractAuto.lean new,
# LinkedCpiAuto.lean appended, two imports dropped; LeanSVM.Compiler.* untouched), so every lean-svm def the 13 rows reach is
# byte-identical.
_SEC8 = ("f8be70e re-review: binders `(art : CheckedArtifact ..) {lowerPriv} {x} {s post}` moved into a section `variable` "
         "(same names, same order, same explicitness; the extra `{op}` variable is only included where the statement uses it), "
         "obligations/outcome names unchanged (`CheckedCursorRuntimeObligations` / `CheckedCursorMachineOutcome`, lean-svm defs "
         "unchanged 7dc0f93->3a06576), abbrev re-exports in TypedCertifiedElfBridge became `export` of the same constants; "
         "statement identical to the 7872a27 form")
_TYPEOF8 = ("; the conclusion is now written `type_of% (<spec> x.ptr s post (handler_ok_of_entry (dispatch_eq_of_opcode hOp) hEntry))`, "
            "which elaborates to the spec lemma's conclusion at input := x.ptr, s' := post; that lemma's statement is byte-identical "
            "7872a27->f8be70e (its file is not in the diff) and equals the old inline conclusion, so the spec lemma is pinned as a "
            "second replacement (the fingerprint only hashes defs, not referenced theorems)")
_TC = "TypedCertified"
_CERT8 = [
 (_TC + "Core.certified_core_chain_step_preserves_globalInv", [_TC + "Core.certified_core_chain_step_preserves_globalInv",
   "PromiseCoreWaveHandlersLiq.core_wave_handlers"], "STRONGER",
  "f8be70e: `(H : WaveHandlers w)` premise DROPPED (discharged inside by commit_step_facts -> "
  "PromiseCoreWaveHandlersLiq.core_wave_handlers w, #200 G1); the 8 protocol conjuncts are folded into the new abbrev "
  "CoreStepFacts w k c cZ = TypedChainStep w k c cZ ∧ w.Inv cZ ∧ TypedChainGlobalInv cZ w.dexKey ∧ w.Frozen c cZ ∧ "
  "liabilities = vaultBal ∧ vaultBal <= splBal ∧ splBal surplus ∧ (non-outflow -> splBal monotone) - identical conjunct list; "
  "every other binder/premise identical. Still conditional on the artifact + per-tx obligations (G6)"),
 (_TC + "Core.certified_core_refines_dispatch_err", [_TC + "Core.certified_core_refines_dispatch_err"], "STRONGER", _SEC8),
 (_TC + "Core.certified_core_refines_dispatch_ok", [_TC + "Core.certified_core_refines_dispatch_ok"], "STRONGER", _SEC8),
 (_TC + "EwmaOracle.certified_ewmaOracle_crank_sound", [_TC + "EwmaOracle.certified_ewmaOracle_crank_sound"], "STRONGER", _SEC8),
 (_TC + "EwmaOracle.certified_ewmaOracle_init_pins_authorities", [_TC + "EwmaOracle.certified_ewmaOracle_init_pins_authorities",
   "TypedEwmaAndOcoSpecs.ewmaOracle_init_pins_authorities"], "STRONGER", _SEC8 + _TYPEOF8),
 (_TC + "LimitMatcher.certified_limitMatcher_cancel_clears_slot", [_TC + "LimitMatcher.certified_limitMatcher_cancel_clears_slot",
   "TypedEwmaAndOcoSpecs.limitMatcher_oco_cancel_clears_slot"], "STRONGER", _SEC8 + _TYPEOF8),
 (_TC + "Matcher.certified_matcher_config_requires_authority", [_TC + "Matcher.certified_matcher_config_requires_authority"],
  "STRONGER", _SEC8),
 (_TC + "Matcher.certified_matcher_quote_bounds", [_TC + "Matcher.certified_matcher_quote_bounds"], "STRONGER", _SEC8),
 (_TC + "OracleAdapter.certified_oracleAdapter_crank_sound", [_TC + "OracleAdapter.certified_oracleAdapter_crank_sound",
   "TypedOracleAdapterSpecs.oracleAdapter_crank_respects_pin_and_auth"], "STRONGER", _SEC8 + _TYPEOF8),
 (_TC + "OracleAdapter.certified_oracleAdapter_init_sound", [_TC + "OracleAdapter.certified_oracleAdapter_init_sound",
   "TypedOracleAdapterSpecs.oracleAdapter_init_pins_feed_and_market"], "STRONGER", _SEC8 + _TYPEOF8),
 (_TC + "OracleAmmMatcher.certified_oracleAmm_config_requires_authority",
  [_TC + "OracleAmmMatcher.certified_oracleAmm_config_requires_authority"], "STRONGER", _SEC8),
 (_TC + "OracleAmmMatcher.certified_oracleAmm_quote_sound", [_TC + "OracleAmmMatcher.certified_oracleAmm_quote_sound",
   "TypedOracleAmmSpecs.oracleAmm_match_bounds_and_return_header"], "STRONGER", _SEC8 + _TYPEOF8),
 ("TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace", ["AbstractInsuranceSpecs.combinedInsTrace_refines_insPoolTrace",
   "AbstractInsuranceSpecs.moduleInsStep_refines_insPoolTrace"], "EQUIVALENT",
  "f8be70e (#206 G5 refactor): CombinedInsStep's modDeposit/modWithdraw constructors moved verbatim (field-for-field identical: tx, "
  "AgaveTxBounds, kind, run, parse, pool, core, init/own/len/magic/mktId/burn, LiquidityLayout / InsWithdrawLayoutOk, Cpi contract) "
  "into a new inductive ModuleInsStep, wrapped by the single constructor CombinedInsStep.module; coreMktStep unchanged (still takes "
  "MktInsStepLaw - discharged for compiled Core.dispatch only through the separate CompiledInsStep, see "
  "PromiseCoreMktInsLaw.ins_lp_share_conservation_unconditional_core); same step relation up to the injective wrapper; theorem "
  "statement identical; section ctx change = stray neighbouring-section macros dropped (`set_option autoImplicit false` only)"),
]
for _old, _new, _v, _why in _CERT8:
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, _new, _v, _why + ((" || " + _prior[-1][3][:600]) if _prior else ""))
_R8 = [
 ("TypedEntrypointDispatch.core_entrypoint_protocol",
  [_TC + "Core.entry_ok_iff", "TypedChainComposition.typed_of_exec", "TypedChainComposition.TypedChainStep.facts",
   "PromiseCoreWaveHandlersLiq.core_wave_handlers"], "EQUIVALENT",
  "f8be70e RESTORED (#200 G1 composition, surfaced by the #206 G6 lift review; available since 7872a27, missed there): "
  "TypedCertifiedCore.entry_ok_iff turns `Core.entrypoint .. = (0, t)` into `Core.dispatch .. = .ok () t`; typed_of_exec with the "
  "SAME premises as the old theorem (bounds, CpiPolicyAgave, Token2022NoOwnerEscalation, ExtendedSignerOk, TxVaultScope) gives "
  "TypedChainStep w k c (executeChainTxnWithCpi ..) = commitTx c metas signers t; TypedChainStep.facts (core_wave_handlers w) with "
  "the old `w.Inv c` gives w.Inv ∧ w.Frozen ∧ splBal c + vaultBal c' <= splBal c' + vaultBal c - exactly the old 3 conjuncts "
  "(the same composition as TypedCertifiedCore.commit_step_facts). No new premise; w.Inv carries the 7e4c2cf close-authority "
  "conjunct in premise and conclusion as every row since 7e4c2cf"),
 ("TypedModuleMathAndIns.mktInsStepLaw_of_repayRecord",
  ["PromiseCoreMktInsLaw.law_of_insRel", "Percolator.Core.Kernels.Specs.InsRel.repay"], "EQUIVALENT",
  "f8be70e RESTORED (#206 G5 record shapes): with r := minU capDeb insFronted, the old record equation gives status/maxFrontBps/"
  "insuranceAuth kept, insurance' = insurance + r, insFronted' = insFronted - r, r <= insFronted (ld_le) and the old hNW is "
  "InsRel.repay's no-wrap premise once MktInsStepLaw's own isLiveMktAcct premise identifies the raw acctMkt* reads with "
  "Market.readBytes fields (law_of_insRel does this bridge); so InsRel.repay + law_of_insRel give MktInsStepLaw pid sg m1 m2 for "
  "any pid/sg with no new premise"),
]
for _old, _new, _v, _why in _R8:
    _prior = [r for r in R if r[0] == V + _old]
    add(_old, _new, _v, _why + ((" || history: " + _prior[-1][2] + ": " + _prior[-1][3][:250]) if _prior else ""))
# still WEAKER: f8be70e notes prepended (PARTIAL narrowings, or why G2/G5/G6 does not restore)
_P8 = {
 "TypedOracleFieldFrameFinal.dispatchFrame":
  "f8be70e PARTIAL, gap narrowed: the cited core_dispatch_oracle_field_frame_20 is DELETED (#219 cut, PromiseCoreFullFrame); "
  "PromiseCoreWaveHandlersLiq.core_dispatch_oracle_field_frame_21 now covers every opcode but 4, Liquidate (both modes) and "
  "CreateMarket included, every w.progId market of any DEX (old: w.dexKey markets only). Remaining deltas vs old: (a) NEW premise "
  "w.Inv c (old dispatchFrame had none; _20 had none either) - reachable-state only; (b) the op = UpdateOracle -> UpdateOK "
  "(oracleAuth in signers, lastOracleSlot < slot) conjunct exists at head only as AbstractSimpleSpecs.oracle_effect / "
  "PromiseCoreCompiledBridge.updateOracle_summary on serializeTx (default CPI handler), not on the serializeTxWithCpi .. hCpi "
  "dispatch run the old theorem quantified over",
 "TypedBufferShortfallAccounting.nonbankrupt_ops_never_charge_buffer":
  "f8be70e PARTIAL, gap narrowed: the cited core_dispatch_nonbankrupt_preserves_buffer_20 / _cumBadDebtPaid_20 are DELETED (#219 "
  "cut); PromiseCoreWaveHandlersLiq.core_dispatch_nonbankrupt_preserves_buffer_21 / _cumBadDebtPaid_21 cover mode-1 Liquidate "
  "(ix[1] = 1) and frame EVERY initialised market of the DB (stronger coverage). Remaining deltas vs old: dispatch-level run "
  "(old: op.handler run), TxVaultScope for all ops (old: scope only for liquidate), takeover stated as ix[1] = 1 (old: "
  "liquidationInputMode = some 1), and the old conclusion also derived that the instruction's market slots metas[1] / "
  "metas[6+i] (0 < k <= 8) exist pre and post, which MktKept (caller supplies c.accts k = some a ∧ IsMktAcct) does not",
}
_G5NOTE = ("f8be70e #206 G5 checked, NOT restored: core_dispatch_mktInsStepLaw / core_op_mktInsStepLaw give MktInsStepLaw only "
           "(MktBufStepLaw no longer exists at head) and need w.Inv c, Token2022NoOwnerEscalation, ExtendedSignerOk, scope")
_G5TRACE = ("f8be70e #206 G5 checked, NOT restored: ins_lp_share_conservation_unconditional_core covers only the insurance "
            "(I+F)/S ledger over CompiledInsStep, assumes w.Inv c per Core step (not derived along the ledger trace), and has no "
            "BufferTrace / buffer cash conservation / w.Inv cN / snapshot-log conclusion")
for _o in ["TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws", "TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws",
           "TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws",
           "TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws"]:
    _P8[_o] = _G5NOTE
for _o in ["TypedAgavePoolHistoryProjection.agaveTrace_general_pool_nav", "TypedAuthenticInterleavedPoolHistory.interleaved_agave_module_pool_nav",
           "TypedCorePoolHistoryProjection.history_pool_nav", "TypedCorePoolNavComplete.compiled_core_and_pool_trace_nav",
           "TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace"]:
    _P8[_o] = _G5TRACE
for _old, _note in _P8.items():
    _prior = [r for r in R if r[0] == V + _old]
    assert _prior, _old
    _o, _n, _v, _r = _prior[-1]
    assert _v == "WEAKER", (_old, _v)
    add(_old, [x.replace(V, "") for x in _n], _v, _note + " || " + _r[:600])

# ---------------- 338740e..d05d826 (Layer-0 insurance / vault-CPI / simple-spec cleanup; proof-only, no lean-svm bump) ----------------
# Review: proof-ledger/REVIEW-d05d826.md. All 22 flagged rows are in AbstractInsuranceSpecs.lean. Statement text and every
# transitive definition hash are identical 338740e -> d05d826 for the 19 FOUND-CHANGED rows; the only fingerprint input that moved
# is the section context, which gained two new macros (local `commitExitPost%`, local `withdrawAccs%`) that none of these
# statements use. The three `open` lines that were deleted (file lines 258, 560, 847-848 at 338740e) only re-opened namespaces
# already opened at file level (lines 3-6), so name resolution is unchanged.
_ND = ("d05d826 re-review: statement text identical and every transitive def hash identical 338740e->d05d826 "
       "(the checker's per-row tclosure diff is empty); the fingerprint moved only because the section ctx gained two new "
       "macros, local `commitExitPost%` (Kit.commitExitFrame's old inline conclusion, verbatim) and local `withdrawAccs%` "
       "(`insAccounts% destTok, parseIxOnly input s = .ok (n, pool, ix, progId) s ∧ cursorChain% destTok, _`, the old inline "
       "prefix verbatim), neither used by this statement; the deleted `open` lines duplicated the file-level opens")
_WR = ("; the statement is `type_of% ((withdrawalRun ..).i)` and Kit.withdrawalRun is now `type_of% (withdrawalKRun offEq opEq "
       "tagEq contractEq hSpLo hSpHi (runOfPoolKind hK h)).1` with the SAME binders/premises (offEq/opEq/tagEq/contractEq, "
       "888 < sp, sp <= STACK_MEM_HI, peekPoolKind, handleWithdraw run); private withdrawalKRun takes the handleWithdrawK k "
       "run and concludes (OLD ∧ mktId ∧ mismatch) where OLD, after expanding withdrawAccs%, is token-for-token the 338740e "
       "Kit.withdrawalRun conclusion (checked by normalised text compare), so every projection is unchanged; Kit.withdrawalRun "
       "is pinned as an extra replacement because the fingerprint does not hash referenced theorems (withdrawalKRun is "
       "private and the checker cannot pin private theorems: a later edit to withdrawalKRun alone is NOT detected)")
_MK = ("d05d826: statement changed from `type_of% (withdrawK_marketId_run hSpLo hSpHi h).1` (private, deleted) to "
       "`type_of% (withdrawalKRun rfl rfl rfl rfl hSpLo hSpHi h).2.1`; same section binders (kind, input, s, s', 888 < sp, "
       "sp <= STACK_MEM_HI, handleWithdrawK kind run); withdrawalKRun's .2.1 / .2.2 are token-for-token the old "
       "withdrawK_marketId_run .1 / .2 after expanding withdrawAccs% (normalised text compare), and the rfl arguments only fix "
       "cashOff/op/tag/contract, which .2.x does not mention. No premise added; the #98 Item 4 guarantee (a Core CPI from "
       "handleWithdrawK implies mkt is percProg-owned, >= MktOff.size, MAGIC_MARKET and mkt.marketId = pool.marketId) is "
       "unchanged; withdrawalKRun is private and cannot be pinned, so a later edit to it alone is NOT detected")
_KWR = [_AI + "Kit.withdrawalRun"]
_D05_WR = {"compiled_withdraw_timer_gate", "compiled_withdraw_consumes_pending", "compiled_withdraw_exact_payout",
           "compiled_insWithdraw_refines_insPoolStep", "compiled_buffer_pool_withdraw_cpi_op25"}
_D05 = ["TypedInsuranceSpecs." + n for n in [
  "compiled_buffer_pool_withdraw_cpi_op25", "compiled_cancelWithdraw_resets_start_slot", "compiled_deposit_binds_marketId",
  "compiled_deposit_minShares_and_latest_startSlot", "compiled_deposit_pricing_and_cpi", "compiled_insDeposit_refines_insPoolStep",
  "compiled_insWithdraw_refines_insPoolStep", "compiled_requestWithdraw_live_binds_marketId", "compiled_requestWithdraw_locks_timer",
  "compiled_requestWithdraw_requires_delay", "compiled_withdraw_consumes_pending", "compiled_withdraw_exact_payout",
  "compiled_withdraw_timer_gate", "depositSpec_of_run", "insuranceModule_depositK_rejects_truncated_minShares",
  "insuranceModule_deposit_enforces_ix_len", "insuranceModule_initPool_enforces_rent_floor_168",
  "insuranceModule_requestWithdraw_mismatched_marketId_zero_cap", "withdraw_exact_payout_nonzero"]] + [
  "TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot", "TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer"]
for _old in _D05:
    _prior = [r for r in R if r[0] == V + _old]
    assert _prior, _old
    _o, _n, _v, _r = _prior[-1]
    assert _v in ("EQUIVALENT", "STRONGER"), (_old, _v)
    _new = [x.replace(V, "") for x in _n]
    _why = _ND
    if _old.split(".")[-1] in _D05_WR:
        _new = _new + [x for x in _KWR if x not in _new]
        _why = _ND + _WR
    add(_old, _new, _v, _why + " || " + _r[:600])
_old = "TypedInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId"
_prior = [r for r in R if r[0] == V + _old]
assert _prior and _prior[-1][2] == "EQUIVALENT", _old
add(_old, [_AI + "insuranceModule_withdrawK_payout_requires_live_matching_marketId"], "EQUIVALENT",
    _MK + " || " + _prior[-1][3][:600])

# ---------------- d05d826..1258d35 (#220 Stage 1: coreRebalance removed, per-opcode CoreOpSpec, 21/21 MktBufStepLaw; lean-svm 69cb22d -> 9e1783a) ----------------
# Review: proof-ledger/REVIEW-1258d35.md. Checker before review: 28 same, 0 changed, 0 missing, 182 ok, 550 WEAKER. No row restored.
# The notes below are prepended to rows that #220 named as G2-dependent (MktBufStepLaw rows, buffer / pool-NAV trace rows) so
# the reason each one is still WEAKER at 1258d35 is recorded on the row.
_G12BUF = ("1258d35 #220 Stage 1 checked, NOT restored: MktBufStepLaw is back at head (AbstractInsuranceSpecs, discharged for 21/21 "
           "opcodes by PromiseCoreMktInsLaw.core_dispatch_mktBufStepLaw), but it is a NEW definition under the old name: "
           "(a) the signed-withdraw branch keeps cumBadDebtPaid instead of the old insurance/insFronted frame (I2 = I1 ∧ F2 = F1), "
           "(b) the drop branch ties B1-B2 to cumBadDebtPaid but drops the old I1+F1 <= I2+F2 coupling and BufStatusMono "
           "(only RESOLVED -> RESOLVED is kept), (c) on a step ending RESOLVED with bufferAuth = 0 it constrains nothing, where the "
           "old law required BufResolvedSweep (exact dustSweepSpec routing). Head MktInsStepLaw ∧ MktBufStepLaw does not imply the "
           "1fe22d9 MktBufStepLaw (counterexample shape: insuranceAuth and bufferAuth both sign, I and B both drop, status kept)")
_G12NAV = ("1258d35 #220 Stage 1 checked, NOT restored: new PromiseCoreMktInsLaw.buf_lp_share_conservation_unconditional_core "
           "gives only buffer cash/shares ratio monotonicity over CompiledBufStep, whose Core constructor carries `inv : w.Inv c` "
           "per step (not derived along the trace) and `noBadDebt : cumBadDebtPaid m2 = cumBadDebtPaid m1` (bad-debt charging "
           "Core steps are excluded from the trace, not proved); ModuleBufStep carries layout/contract premises; no BufferTrace "
           "cumIn/cumOut/cumCharged accounting, no combined insurance+buffer snapshot log, no w.Inv cN")
_P12 = {
 "TypedOracleFieldFrameFinal.dispatchFrame":
  "1258d35 PARTIAL, delta (b) narrowed: PromiseCoreWaveHandlersSimple.simple_auth_spec now gives the UpdateOracle authority "
  "((mktOf m).oracleAuth = metas[1] ∧ metas[1] ∈ signers) on the serializeTxWithCpi .. hCpi run (and CoreOpSpec carries it at "
  "dispatch level); the `lastOracleSlot < slot` half of UpdateOK is still only on serializeTx (AbstractSimpleSpecs.oracle_effect). "
  "Delta (a) (new w.Inv c premise) unchanged; core_dispatch_oracle_field_frame_21 still present",
}
for _o in ["TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws",
           "TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws"]:
    _P12[_o] = _G12BUF
for _o in ["TypedAgavePoolHistoryProjection.agaveTrace_general_pool_nav", "TypedAuthenticInterleavedPoolHistory.interleaved_agave_module_pool_nav",
           "TypedCorePoolHistoryProjection.history_pool_nav", "TypedCorePoolNavComplete.compiled_core_and_pool_trace_nav",
           "TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace",
           "TypedBufferNavAndBounty.combinedBufTrace_refines_bufferTrace"]:
    _P12[_o] = _G12NAV
for _old, _note in _P12.items():
    _prior = [r for r in R if r[0] == V + _old]
    assert _prior, _old
    _o, _n, _v, _r = _prior[-1]
    assert _v == "WEAKER", (_old, _v)
    add(_old, [x.replace(V, "") for x in _n], _v, _note + " || " + _r[:600])
# RESTORED (2): single-handler WithdrawInsurance rows. The old conclusion follows from the head backward spec with the SAME premises
# (bounds, CpiPolicyAgave pid hCpi, pid ≠ Token-2022, the handleWithdrawInsurance run; no w.Inv): available since f8be70e, missed
# at f8be70e / fc374b5 / d05d826 because only the 21-op law was tested against these rows.
_WI = ["AbstractVaultSpecs.handleWithdrawInsurance_gen", "PromiseCoreMktInsLaw.law_withdraw"]
_WIWHY = ("1258d35 RESTORED (composition; available since f8be70e, missed there): handleWithdrawInsurance_gen (same premises: bounds, "
          "CpiPolicyAgave pid hCpi, pid ≠ Token-2022, run) gives slot bundle b with MarketDebitFacts (Authorization incl. "
          "metas[2] ∈ signers, insuranceAuth m = metas[2] ≠ 0, 0 < amt ≤ m.insurance) and PostGen with market update "
          "m ↦ {m with insurance := m.insurance − amt}; PreGen gives c.accts (b.key 1) = some (b.acct 1) owned by pid, Market.size, "
          "MAGIC_MARKET (PreGen.stPresent/stOwner/stSize/stMagic); PostGen.stateCommit gives the committed account m2 at b.key 1 "
          "with the same owner/size and Market.readBytes m2.data = {m1 with insurance := ..}. Hence insuranceAuth signs, insurance strictly drops (amt > 0), insFronted and status equal; "
          "law_withdraw gives MktInsStepLaw; the 1fe22d9 MktBufStepLaw (not defined at head) holds by its top-up branch "
          "(B2 = B1, F2 = F1, status kept) and its resolution clause by status/F kept - the deleted 1fe22d9 "
          "mktBufStepLaw_of_keepRecord argument, pure unfolding; ResolvedFrontedZero m1 -> m2 likewise (status, F kept). "
          "No new premise")
for _old in ["TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws", "TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws"]:
    _prior = [r for r in R if r[0] == V + _old]
    assert _prior and _prior[-1][2] == "WEAKER", _old
    add(_old, _WI, "EQUIVALENT", _WIWHY + " || history: WEAKER: " + _prior[-1][3][:400])

# ---------------- 1258d35..5da2c1f (cb51910 Token-2022 compression; 5da2c1f #220 Stage 1B-1 "full MktBufStepLaw"; proof-only) ----------------
# Review: proof-ledger/REVIEW-5da2c1f.md. Checker before review: 28 same, 0 changed, 0 missing, 184 ok, 548 WEAKER.
# MktBufStepLaw at 5da2c1f (AbstractInsuranceSpecs.lean:1012) implies the 1fe22d9 MktBufStepLaw pointwise: clauses 1-2 are
# identical; branches 1-3 are the 1fe22d9 branches plus cumBadDebtPaid conjuncts; BufResolvedSweep's insFronted conjunct is
# now conditional, but BufResolvedRouting (identical defs: bufPreSweep, dustSweepSpec, all three stages) forces F2 = 0 on the
# dust-sweep path (stageOrphanIns zeroes insFronted) and on WINDDOWN -> RESOLVED, and on RESOLVED -> RESOLVED with claims left
# m2 = pre-sweep record (B, F, status unchanged) = the 1fe22d9 top-up branch.
_R5LAW = ("5da2c1f RESTORED (STRONGER): PromiseCoreMktInsLaw.core_op_mktStepLaws has the SAME binders as the old theorem (w, "
          "AgaveTxBounds, w.Inv c, CpiPolicyAgave, Token2022NoOwnerEscalation, ExtendedSignerOk, w.VaultSeedScope op metas, "
          "op.handler run on serializeTxWithCpi, pre/post lookups at the tracked key) minus live1/live2/zero, and concludes "
          "MktInsStepLaw (text-identical to 1fe22d9) ∧ MktBufStepLaw. The 5da2c1f MktBufStepLaw implies the 1fe22d9 one: "
          "clauses 1-2 identical; signed-withdraw branch = old (B2<=B1, I2=I1, F2=F1) + cumBadDebtPaid kept; top-up = old + "
          "cum kept; charge = old (B2<=B1, I1+F1<=I2+F2, BufStatusMono) + exact cum delta; BufResolvedSweep: only the F2 = 0 "
          "conjunct is now conditional on (st1 != RESOLVED ∨ F1 = 0), and BufResolvedRouting (bufPreSweep/dustSweepSpec/"
          "stage* text-identical to 1fe22d9 TypedBufferNavAndBounty/TypedDustRouting) gives F2 = 0 when st1 = WINDDOWN "
          "(bufPreSweep sets insFronted 0) or the dust sweep runs (stageOrphanIns sets insFronted 0), and otherwise m2 = "
          "pre-sweep record with B2 = B1, F2 = F1, status kept = old top-up branch. ResolvedFrontedZero m2 follows from "
          "MktInsStepLaw clause 2 + zero m1 (1fe22d9 resolvedFrontedZero_of_ins_law argument, pure). Byte accessor = record "
          "field by rfl (used as such in PromiseCoreMktInsLaw.bufResolvedSweep_authed_buffer_ge). Transitive-def diff "
          "(proof_ledger explain_tdeps, old row @1fe22d9 vs core_op_mktStepLaws @5da2c1f): only MktBufStepLaw, BufResolvedSweep, "
          "BufResolvedRouting(M), bufPreSweep(M), acctMktCumBadDebtPaid moved (plus ctx-only defs); TypedChainGlobalInvAt "
          "(w.Inv), VaultSeedScope, isLiveMktAcct, MktInsStepLaw, LiveOp handlers are hash-identical")
_old = "TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws"
_prior = [r for r in R if r[0] == V + _old]
assert _prior and _prior[-1][2] == "WEAKER", _old
add(_old, ["PromiseCoreMktInsLaw.core_op_mktStepLaws"], "STRONGER", _R5LAW + " || history: WEAKER: " + _prior[-1][3][:400])
_R5SW = ("5da2c1f RESTORED (EQUIVALENT): PromiseCoreWaveHandlersTrade.sweep_dust_spec (pf.leg (i := 0), Ctx.init, resolved, "
         "run) gives Market.read t m = if totalPosPnl = 0 then (dustSweepSpec ..).2 else Market.read s m; no stage of "
         "dustSweepSpec writes resolvedNum/resolvedDen/totalPosPnl/status/marketId and stageOrphanIns sets insFronted := 0, "
         "else-branch keeps the record (zero premise gives insFronted = 0). This is exactly the 2a912a9 proof (which used "
         "TypedDustRouting.resolved_dust_routing_exhaustive .1.2). Same premises (PFrame, resolved, zero, run)")
_old = "TypedResolveWinnerHaircut.compiled_sweep_resolved_fields"
_prior = [r for r in R if r[0] == V + _old]
assert _prior and _prior[-1][2] == "WEAKER", _old
add(_old, ["PromiseCoreWaveHandlersTrade.sweep_dust_spec", "PFrame.leg"], "EQUIVALENT",
    _R5SW + " || history: WEAKER: " + _prior[-1][3][:400])
_P13 = {
 "TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws":
  "5da2c1f checked, gap narrowed, still WEAKER: the MktInsStepLaw ∧ MktBufStepLaw ∧ ResolvedFrontedZero conjuncts are now "
  "implied (core_op_mktStepLaws; 5da2c1f MktBufStepLaw implies the 1fe22d9 law, see compiled_core_liveOp_tracked_market_ins_buf_laws), "
  "but the 4th conjunct (op != withdrawInsurance -> CombinedInsStep ∧ ∃ a b, CombinedBufStep ∧ BufferTrace a b with "
  "a.cash/b.cash = buffer) is only half available: CombinedInsStep.coreMktStep exists at head, but the buffer half has "
  "no counterpart. CombinedBufStep, BufferTrace, CoreBufExecution and CoreBufLiveOpRecord do not exist at 5da2c1f, and "
  "the 1fe22d9 proof built that half from per-op CoreBufLiveOpRecord exact-amount records and opcode classes "
  "(coreDeposit/coreWithdraw/coreCharge with BufChargeOp/coreKeep with BufKeepOp, cumIn/cumOut/cumCharged). That is "
  "more than the inequality-shaped MktBufStepLaw, so the WithdrawInsurance precedent (a Prop law unfolded) does not "
  "extend to it",
 "TypedDustRouting.resolved_dust_routing_exhaustive":
  "5da2c1f checked, gap narrowed, still WEAKER: PromiseCoreWaveHandlersTrade.sweep_dust_spec restores the market half "
  "(Market.read t m = (dustSweepSpec ..).2 on resolved markets with totalPosPnl = 0) and hence the market field formulas; "
  "the Dex half (Dex.read t d = (dustSweepSpec ..).1) and DustRouting are not stated at head (sweep_keeps gives only a "
  "DexTrace of .sweep steps)",
}
_G13NAV = ("5da2c1f checked, NOT restored: buf_lp_share_conservation_unconditional_core renamed (honestly) to "
           "PromiseCoreMktInsLaw.buf_lp_share_conservation_noBadDebt_core; CompiledBufStep.coreTrace now takes a multi-tx "
           "CompiledCoreBufStep segment with w.Inv derived inside it (core_buf_trace_preserves) but each segment carries its "
           "own hInv0 : w.Inv c0, not chained across segments or module steps; CompiledCoreBufStep still carries noBadDebt "
           "(bad-debt Core steps excluded); ModuleBufStep still carries layout/contract; S is free per coreTrace; no "
           "BufferTrace cumIn/cumOut/cumCharged, no snapshot log, no w.Inv cN")
for _o in ["TypedAgavePoolHistoryProjection.agaveTrace_general_pool_nav", "TypedAuthenticInterleavedPoolHistory.interleaved_agave_module_pool_nav",
           "TypedCorePoolHistoryProjection.history_pool_nav", "TypedCorePoolNavComplete.compiled_core_and_pool_trace_nav",
           "TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace",
           "TypedBufferNavAndBounty.combinedBufTrace_refines_bufferTrace"]:
    _P13[_o] = _G13NAV
for _old, _note in _P13.items():
    _prior = [r for r in R if r[0] == V + _old]
    assert _prior, _old
    _o, _n, _v, _r = _prior[-1]
    assert _v == "WEAKER", (_old, _v)
    add(_old, [x.replace(V, "") for x in _n], _v, _note + " || " + _r[:600])

# ---------------- 5da2c1f..b28fa8c (1671213 Incentives/VaultCpi compression; b28fa8c #220 Stage 1B-2 "CoreOpStep, drop lowerVNav"; proof-only) ----------------
# Review: proof-ledger/REVIEW-b28fa8c.md. Checker before review: 28 same, 0 changed, 1 missing (this row: replacement
# fingerprint moved), 185 ok, 546 WEAKER. explain_tdeps core_op_mktStepLaws 5da2c1f -> b28fa8c: only MktBufStepLaw moved
# (3c3b6f446b0c -> ad17064f9daa); statement and section context unchanged. The only edit is the charge disjunct:
#   5da2c1f: B2 <= B1 ∧ (B2 < B1 -> cum2 = cum1 + (B1 - B2)) ∧ I1+F1 <= I2+F2 ∧ BufStatusMono
#   b28fa8c: B2 <= B1 ∧ st2 != RESOLVED ∧ cum2 = cum1 + (B1 - B2) ∧ I1+F1 <= I2+F2 ∧ BufStatusMono
# i.e. two conjuncts added (one strengthened from conditional to unconditional), none dropped, so the b28fa8c law implies
# the 5da2c1f law, which implies the 1fe22d9 law (REVIEW-5da2c1f.md section 2).
_R6LAW = ("b28fa8c re-reviewed, still STRONGER: core_op_mktStepLaws statement + section context unchanged; the only moved "
          "reachable def is MktBufStepLaw (AbstractInsuranceSpecs.lean:1012), whose charge disjunct gains "
          "acctMktStatus a2 != RESOLVED and makes the cumBadDebtPaid delta unconditional (was guarded by B2 < B1); every "
          "other clause is text-identical, so b28fa8c law => 5da2c1f law => 1fe22d9 law. No new premise")
_old = "TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws"
_prior = [r for r in R if r[0] == V + _old]
assert _prior and _prior[-1][2] == "STRONGER", _old
add(_old, ["PromiseCoreMktInsLaw.core_op_mktStepLaws"], "STRONGER", _R6LAW + " || " + _prior[-1][3][:1200])

# ---------------- 0bfa911..d37b2e8 (d37b2e8 PROGRAM change: RewardModule binds marketId/dex/recipient, #223) ----------------
# Review: proof-ledger/REVIEW-d37b2e8.md. Checker before review: 24 same, 4 changed, 0 missing, 186 ok, 546 WEAKER
# (0bfa911 alone: 28/0/0/186/546, so all 4 come from d37b2e8). Program diff: RewardModule.lean only
# (RewOff.size 400 -> 408, RewOff.marketId @400 stored at InitReward; StartEpoch body outlined into
# startEpochPullAndTail with mktIsLive += mkt.dex == dex ∧ mkt.marketId == cfg.marketId ∧ mkt.rewardRecipient == rewAuthPda;
# two new StartEpoch requires: quoteVault.dataLen >= 165 and quoteVault.owner(+32) == rewAuthPda).
_RM = "TypedRewardModuleSpecs."
_RMC = "TypedCertifiedRewardModule."
_D37 = [
 (_RMC + "entry_ok_iff", "EQUIVALENT",
  "d37b2e8 (program change, #223): statement text identical (entrypoint = (0, post) <-> dispatch = .ok () post, by "
  "runEntry_ok_iff); only the reachable handler bodies moved (handleInitReward, handleStartEpoch, new "
  "startEpochPullAndTail). The section pins expectedElfSize 38280 -> 38752 and expectedSha256Hex 90d26feb.. -> "
  "a661b73a.. (also TypedCertifiedIndex): same claim about the new artifact; hash not reproduced by us"),
 (_RM + "rewardModule_deposit_claim_conserved", "EQUIVALENT",
  "d37b2e8: statement text identical. Conjuncts are SubmitBid / ClaimQuote backward facts, dispatch opcode in {0..4}, "
  "pure payout arithmetic and RewOff span-disjointness of fixed offsets (unchanged offsets). The moved reachable defs "
  "(handleInitReward, handleStartEpoch via dispatch) affect none of the conclusions; checkRewardCfg inside "
  "SubmitBid/ClaimQuote now requires dataLen == 408 (RewOff.size), which only changes which accounts reach the "
  "success path, not what the theorem concludes about them"),
 (_RM + "startEpochTail_terminal_dust_succeeds", "EQUIVALENT",
  "d37b2e8: startEpochTail body unchanged; only the cfg-span premises widen 400 -> 408 (hC, hDisj, hKDC) to the new "
  "RewOff.size. JUDGEMENT CALL: formally a stronger hypothesis, but every cfg that reaches startEpochTail passed "
  "checkRewardCfg (dataLen == 408), so the 408-byte span is exactly the account's data extent and is dischargeable from "
  "input serialization exactly as the 400-byte span was at 400B. Same conclusion (forward existence, virtBids = 0, "
  "quotePot = activeQuote = totalPot, rollover' = 0). No lost user guarantee"),
 (_RM + "rewardModule_startEpoch_resolved_submin_clears", "EQUIVALENT",
  "d37b2e8: same binders and conjunct list; cfg-span antecedents 400 -> 408 (as startEpochTail_terminal_dust_succeeds); "
  "the let-bound mktIsLive gains mkt.dex == dex ∧ mkt.marketId == cfg.marketId ∧ mkt.rewardRecipient == rewAuthPda, "
  "exactly the new program (#223 fix), so mktTerminal is wider. RESIDUAL (not a new premise): conjunct "
  "(totalPot < minBatch -> mktTerminal) no longer says 'only closed/non-Market or RESOLVED'; for the genuine bound "
  "market the new disjuncts are unreachable only via unstated handler pins (dex == cfg.dex RewardModule.lean:908, immutable "
  "Market.dex/marketId/rewardRecipient, and rewAuthPda == quoteVault.owner :916, which checkInitializedTokAcc pins to the "
  "real PDA at InitReward). The old conclusion likewise relied on the unstated mkt == cfg.market pin (:909). The old "
  "reading is false for the new program by design (re-created markets must drain)"),
]
for _old, _v, _why in _D37:
    add(_old, [_old], _v, _why)

# ---------------- 13b6307..d053371 (Verify-only refactor of PromiseCoreCranksFwd, 717 -> 667 LOC) ----------------
# Review: proof-ledger/REVIEW-d053371.md. Checker before review: 24 same, 0 changed, 2 missing-unreviewed, 188 ok, 546 WEAKER.
# Only Percolator/Verify/PromiseCoreCranksFwd.lean + docs changed. Statement text and transitive-def fingerprints of both
# replacements are identical 13b6307 -> d053371; only the section context moved: the four `set_option hygiene false in
# scoped notation` abbreviations M₃ / M₀ / H₀ / L₀ became `local macro`s that splice `Lean.mkIdent` idents for
# dex/mkt/pfl/ch/i (same use-site resolution, same expansion). No other file uses these notations.
_D053 = ("d053371 re-review: statement text and every transitive def fingerprint identical 13b6307->d053371; section-context "
         "change only: hygiene-false scoped notations M₃/M₀/H₀/L₀ rewritten as local macros with mkIdent idents "
         "(identical expansion: crankMetas dex mkt pfl / mktOf ch mkt / hdrOf ch pfl / legOf ch pfl i.toNat); proof refactor "
         "only (new private helpers slotPrep/exitStruct/mktUpd/closeSide_fwd/crankClockLeg), no sorry/axiom/native_decide added")
for _old, _new in [("TypedWindDownTrace.op13_clearDeadLeg_constructive", "PromiseCoreCranksFwd.op13_clearDeadLeg_constructive"),
                   ("TypedWindDownAndLiveness.op17_claimResolved_constructive", "PromiseCoreCranksFwd.op17_claimResolved_constructive")]:
    _prior = [r for r in R if r[0] == V + _old][-1]
    add(_old, [_new], _prior[2], _D053 + " || prior: " + _prior[3][:400])

# ---------------- d053371..b46e2f8 (Verify-only: M₃/M₀/H₀/L₀ macros inlined in PromiseCoreCranksFwd; PromiseCoreTradeFwd M₆ inlined) ----------------
# Review: proof-ledger/REVIEW-b46e2f8.md. Checker before review: 24 same, 0 changed, 2 missing-unreviewed, 188 ok, 546 WEAKER.
# Statements of both replacements equal the d053371 statements with the macros expanded (token diff: only redundant
# parentheses and `UInt64.toNat i` written `i.toNat`); transitive-def fingerprints identical; the section context
# lost the four local macros and nothing else. The other 106 pins (incl. the 3 TypedRewardModuleSpecs pins) are unmoved.
_B46 = ("b46e2f8 re-review: the local macros M₃/M₀/H₀/L₀ are deleted and their expansions inlined into the statement "
        "(crankMetas dex mkt pfl / mktOf ch mkt / hdrOf ch pfl / legOf ch pfl i.toNat); token-level diff vs the "
        "macro-expanded d053371 statement shows only redundant parentheses and UInt64.toNat i -> i.toNat (same term); "
        "every transitive def fingerprint identical; no sorry/axiom/native_decide added")
for _old, _new in [("TypedWindDownTrace.op13_clearDeadLeg_constructive", "PromiseCoreCranksFwd.op13_clearDeadLeg_constructive"),
                   ("TypedWindDownAndLiveness.op17_claimResolved_constructive", "PromiseCoreCranksFwd.op17_claimResolved_constructive")]:
    _prior = [r for r in R if r[0] == V + _old][-1]
    add(_old, [_new], _prior[2], _B46 + " || prior: " + _prior[3][:600])

# ---------------- d8979ed..a0f0768 (PR #225 head; lean-svm 9e1783a -> d3694c1, additive only) ----------------
# Review: proof-ledger/REVIEW-pr225-a0f0768.md. Checker before review: 21 same, 11 changed, 12 missing-unreviewed,
# 170 ok, 546 WEAKER. Pins written at a0f0768 (PR head, NOT origin/main): do not merge this block into master
# before #225 lands, or the origin/main check goes stale.
# Mechanical moves verified textually: OpcodeInput / CheckedElfWitness / CheckedElfExec / runEntry_ok_iff /
# handler_ok_of_entry / accMemEq_*_off moved byte-identical from TypedCertifiedElfBridge.lean (deleted) to lean-svm
# LeanSVM/Verify/CheckedDispatch.lean@d3694c1 (:41, :172, :183, :47, :59); the checker reports them as GONE because it
# is blind to lean-svm. TypedChainGlobalInvAt := CustodyInv ChainAcct.isInitSplTokenV1 (same body, token argument
# abstracted). WaveHandlers = { get : ∀ o, HandlerPres w o } with HandlerPres = HandlerPost w o (fun _ _ _ =>
# StepFacts w (.live o)) (same proposition as the three 21-field structures). w.Frozen: AuthFrozen text unchanged,
# MarketRules gains marketId so mktFrozenFields also pins marketId (STRONGER; not visible to the fingerprint through
# w.Frozen dot-notation).
_P225 = "a0f0768 (PR #225) re-review: "
_ELF = ("art/obs binders unchanged since f8be70e; reachable OpcodeInput / CheckedElfWitness moved byte-identical to lean-svm "
        "CheckedDispatch.lean@d3694c1:41/:172 (checker blind to lean-svm)")
_TRACE = ("WaveHandlers now one field `get : ∀ o, HandlerPres w o`, HandlerPres = HandlerPost w o (fun _ _ _ => StepFacts w (.live o)) "
          "(same proposition as the SimpleOpsPres/VaultOpsPres/TradeOpsPres 21-field form); TypedChainGlobalInvAt = CustodyInv "
          "isInitSplTokenV1 (identical body); w.Frozen strengthened (mktFrozenFields now includes marketId); core_wave_handlers still "
          "hypothesis-free")
_A225 = [
 ("TypedComposition.bounty_not_claimable", None, None, _TRACE),
 ("TypedComposition.vault_never_insolvent", None, None, _TRACE),
 ("TypedComposition.programAgaveTrace_vault_never_insolvent", None, None, _TRACE),
 ("TypedEntrypointDispatch.core_entrypoint_protocol", None, None,
  _TRACE + "; TypedCertifiedCore.entry_ok_iff and typed_of_exec fingerprints unchanged"),
 ("TypedCertifiedCore.certified_core_chain_step_preserves_globalInv", None, None,
  "statement text unchanged vs d8979ed; CheckedElfExec moved byte-identical to lean-svm CheckedDispatch.lean:183; CoreStepFacts "
  "reaches TypedChainGlobalInvAt = CustodyInv isInitSplTokenV1 (same body) and w.Frozen (now also pins marketId). " + _TRACE),
 ("TypedCertifiedEwmaOracle.certified_ewmaOracle_crank_sound", None, None,
  _ELF + "; inline account/clock/clamp/CPI/readback conjuncts folded into abbrevs CrankAccounts / CrankTrace "
  "(TypedEwmaAndOcoSpecs.lean:117/:136): same quantifier order (n cfg ix progId mkt live ewo perc st; curSlot curTs maxAllowed "
  "nextMark sClk sMd sB sC), EwmaPriceStep body = PriceStep body (text-identical), EwmaCrankPost = Readback (identical), "
  "the post readback moved inside CrankTrace and the machine readback is the CrankTrace continuation: EQUIVALENT to d8979ed"),
 ("TypedCertifiedEwmaOracle.certified_ewmaOracle_init_pins_authorities", None, None,
  _ELF + "; spec ewmaOracle_init_pins_authorities gains parseIxOnly + three nextCursor conjuncts (cfg->ewo->perc->mkt), others unchanged"),
 ("TypedCertifiedLimitMatcher.certified_limitMatcher_cancel_clears_slot", None, None, _ELF + "; spec fingerprint unchanged"),
 ("TypedCertifiedMatcher.certified_matcher_config_requires_authority", None, None, _ELF),
 ("TypedCertifiedMatcher.certified_matcher_quote_bounds", None, None, _ELF),
 ("TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound", None, None, _ELF + "; spec fingerprint unchanged"),
 ("TypedCertifiedOracleAdapter.certified_oracleAdapter_init_sound", None, None, _ELF + "; spec fingerprint unchanged"),
 ("TypedCertifiedOracleAmmMatcher.certified_oracleAmm_config_requires_authority", None, None, _ELF),
 ("TypedCertifiedOracleAmmMatcher.certified_oracleAmm_quote_sound", None, None, _ELF + "; spec fingerprint unchanged"),
 ("TypedRewardModuleSpecs.rewardModule_deposit_claim_conserved", None, "STRONGER",
  "bid prefix now BidInput (TypedRewardModuleSpecs.lean:40): the old nextCursor cfg->epoch->receipt->bidder, bidder signer and "
  "cfg magic PLUS parseIxOnly from the real input, cfg/epoch owner = program, epoch magic and epoch.cfg = cfg; claim side gains "
  "auth/quoteVault cursors, receipt owner, receipt.cfg/epochAcc/epochId bindings; the dispatch-opcode conjunct now ties ix to "
  "parseIxOnly (was a free ∃ ix). Every old conjunct kept"),
 ("TypedSimpleSpecs.handleCloseAccount_spec", None, "STRONGER",
  "AbstractSimpleSpecs.handleCloseAccount_spec gains conjunct `metaIsWritable metas b.accKey = true` (AbstractSimpleSpecs.lean:609); "
  "nothing dropped"),
 ("TypedVaultSpecs.handleDepositCollateral_complete", None, "STRONGER",
  "statement unchanged; reachable PostGen (AbstractToken2022VaultCpi.lean:11) gains fields dexRead/stateRead (post-state Dex and "
  "portfolio reads = update of the pre-state reads); nothing dropped"),
 ("TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity", None, "STRONGER",
  "conjunct `payout ≤ live` replaced by QueuePrice (PromiseCompBackwardSafety.lean:96), whose first conjunct is `out ≤ live` and "
  "which adds delay = 0 -> out = live and the delayed min(live, burn*cap/pending) formula"),
 ("TypedResolveWinnerHaircut.compiled_sweep_resolved_fields", None, None,
  "sweep_dust_spec statement text and def fingerprints unchanged; section context only gained implicit data `variable`s "
  "(w o c metas signers ix sPost φ F n b i R dex retire), no `include`; the statement binds its own `c`"),
]
for _old, _new, _v, _why in _A225:
    _prior = [r for r in R if r[0] == V + _old][-1]
    _o, _n, _pv, _pr = _prior
    add(_old, _new if _new is not None else [x.replace(V, "") for x in _n], _v or _pv, _P225 + _why + " || prior: " + _pr[:500])
# The three per-module entry_ok_iff deleted at a0f0768 (Governance/Incentives/Insurance were SAME rows; Vault had a self-pin).
# Content: lean-svm LeanSVM.Verify.CheckedDispatch.runEntry_ok_iff (CheckedDispatch.lean@d3694c1:47) instantiated at
# dispatch := X.dispatch, since X.entrypoint input s := SolanaM.runEntry (dispatch input) s (GovernanceModule.lean:662,
# IncentivesModule.lean:929, InsuranceModule.lean:869, PercolatorVault.lean:1902). Pinned to the in-file theorems that
# name X.dispatch (dispatch_eq_of_opcode) and X.entrypoint (a certified *_sound) so program edits still trip the row.
for _mod, _sound in [("TypedCertifiedGovernanceModule", "certified_governanceModule_lock_sound"),
                     ("TypedCertifiedIncentivesModule", "certified_incentivesModule_claimEpoch_sound"),
                     ("TypedCertifiedInsuranceModule", "certified_insuranceModule_withdraw_sound"),
                     ("TypedCertifiedPercolatorVault", "certified_percolatorVault_withdraw_sound")]:
    add(_mod + ".entry_ok_iff", [_mod + ".dispatch_eq_of_opcode", _mod + "." + _sound], "EQUIVALENT",
        _P225 + "per-module copy deleted; identical statement is lean-svm CheckedDispatch.runEntry_ok_iff (CheckedDispatch.lean@d3694c1:47) "
        "at dispatch := X.dispatch, because X.entrypoint is definitionally SolanaM.runEntry (X.dispatch input); used via "
        "handler_ok_of_entry (:59) in every certified *_sound / HandlerGuarantee.of_dispatch")
# The three 'FlatNav' WEAKER rows: residual text refreshed (still WEAKER).
for _old in ["TypedCancelRequeue.vault_cancel_request_exists", "TypedEntrypointDispatch.vault_request_delayed_exists",
             "TypedVaultWithdrawFull.handleRequestWithdrawVault_delayed_exists"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        _P225 + "residual refreshed: the FlatNav premise is gone (main had ReqFresh S pnl = the mode-2 scan succeeds; a0f0768 has "
        "PortfolioReady c RM pfl perc pnl, PromiseVaultDelayedExitFwd.lean:373, an account-data restatement of the "
        "scanPvPflPosPnlLoop/verifyLegMarketEntryKLoop requires, sufficient by reqFresh_of_ready :547), so open vault portfolios are "
        "covered. Still WEAKER: the new theorems are ExitStep over a LocalTxSetup chain transaction, not entrypoint/handler "
        "existence on an arbitrary SvmState with ReqPost, and the old FreshHypN-over-mkts premise does not imply PortfolioReady "
        "(no implication proved) || " + _r[:600])

# ---------------- a0f0768..b238c4d (6501db9 reaping/funding, b238c4d linked insurance SPL credit; lean-svm d3694c1 -> 8fc86db) ----------------
# Review: proof-ledger/REVIEW-b238c4d.md. Checker before review: 21 same, 13 changed, 24 missing-unreviewed, 156 ok,
# 546 WEAKER. Extended to 1618a1f (REVIEW-1618a1f.md); pins written at origin/main = 1618a1f (identical fingerprints at b238c4d). No program source change; 10 of 12 certified ELF size/digest pins
# changed (lean-svm compiler). lean-svm commitTx now REAPS zero-lamport writable accounts (World.lean@8fc86db:1003), so every
# row that reaches commitTx changed meaning without a fingerprint change (checker blind to lean-svm).
# Verdict rule for the funding premises: a premise is accepted as non-weakening only if it is (1) on the pre-state,
# (2) forced by the reaping commitTx (without it the conclusion is false for a zero-lamport input account) and
# (3) true of every real Agave account state (Agave never stores a zero-lamport account; SPL native accounts always hold
# the rent reserve above `amount`). StepScope.funds / ExistingFunded / Funded / TransferFunds all meet the rule.
# FundedSite (site state) and the post-state survival facts of linked_withdraw do not; those stay on WEAKER rows.
_PB = "b238c4d re-review (lean-svm d3694c1->8fc86db): "
_ELFB = ("ELF re-pin only: expectedElfSize/expectedSha256Hex changed (compiler change, no program-source change); statement text and "
         "binders unchanged; the `obs : CheckedCursorRuntimeObligations` premise is re-defined in lean-svm (RuntimeAdmissibility.access/"
         ".host now track a dirty set D over ReachD, CertifiedAdmissibility.lean@8fc86db:361; RuntimeAdmissibility.ofGlobal :406 "
         "derives it from the old global form only for syscall-free programs), discharged per input by "
         "FullCursorReplayCertificate.toRuntimeAdmissibility from RuntimeInputContract + CursorRuntimeInput; not formally compared "
         "with the d3694c1 form for programs with syscalls (ofGlobal access case needs no hNoSys, so only `host` is open)")
_FUNDS = ("TypedChainStep.live / TxVaultScope / HandlerPost now carry StepScope (TypedChainComposition.lean:317) = VaultSeedScope + "
          "TransferFunds c metas (lean-svm ExitViewAuto.lean@8fc86db:209: every EXISTING writable input account has lamports != 0 "
          "and every writable native SPL account has amount < lamports). Pre-state, forced by reaping commitTx "
          "(World.lean@8fc86db:1003), true of every Agave state: accepted")
_LIFE = ("w.Frozen is now AuthFrozen ... (fun k => c'.accts k != none) (TypedChainComposition.lean:337, AuthFrozen :216): the "
         "market/retired clauses hold for keys that survive; traces conclude FrozenAlong (:340, keys never deleted in the log). "
         "Per-step, deletion of a market is only possible on Op 19 (core_dispatch_market_fields_kept, "
         "PromiseCoreWaveHandlersLiq.lean:1112) and Op 19 requires a resolved, drained market or empty portfolio "
         "(handleCloseAccount_spec, AbstractSimpleSpecs.lean:642). Fidelity change, not a user-flow loss; the checker does not see "
         "it through dot-notation")
_FWD = ("gains `funded : Funded c metas` (lean-svm ExitViewAuto.lean@8fc86db:172: every writable meta has nonzero lamports). "
        "All writable accounts of this theorem already had to exist; pre-state, forced by reaping, true of every Agave state: accepted")
_CLOSE = ("conclusion now CloseCommit (AbstractSimpleSpecs.lean:541): the source is DELETED (accts = none) and "
          "acctOrEmpty(dest).lamports = old src + old dest; CloseCommit.dest (:546) recovers dest existence when that sum is "
          "positive. Old form (src kept with 0 lamports, dest kept) is false under Agave reaping; no premise added")
_AB = [
 ("TypedCertifiedCore.certified_core_refines_dispatch_ok", "STRONGER", _ELFB),
 ("TypedCertifiedCore.certified_core_refines_dispatch_err", "STRONGER", _ELFB),
 ("TypedCertifiedEwmaOracle.certified_ewmaOracle_crank_sound", "STRONGER", _ELFB),
 ("TypedCertifiedEwmaOracle.certified_ewmaOracle_init_pins_authorities", "STRONGER", _ELFB),
 ("TypedCertifiedLimitMatcher.certified_limitMatcher_cancel_clears_slot", "STRONGER", _ELFB),
 ("TypedCertifiedMatcher.certified_matcher_config_requires_authority", "STRONGER", _ELFB),
 ("TypedCertifiedMatcher.certified_matcher_quote_bounds", "STRONGER", _ELFB),
 ("TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound", "STRONGER", _ELFB),
 ("TypedCertifiedOracleAdapter.certified_oracleAdapter_init_sound", "STRONGER", _ELFB),
 ("TypedCertifiedOracleAmmMatcher.certified_oracleAmm_config_requires_authority", "STRONGER", _ELFB),
 ("TypedCertifiedOracleAmmMatcher.certified_oracleAmm_quote_sound", "STRONGER", _ELFB),
 ("TypedCertifiedCore.certified_core_chain_step_preserves_globalInv", "STRONGER",
  _ELFB + "; hScope reaches StepScope: " + _FUNDS + "; CoreStepFacts' w.Frozen: " + _LIFE),
 ("TypedChainComposition.typed_of_exec", "EQUIVALENT", "hScope : TxVaultScope now yields StepScope: " + _FUNDS),
 ("TypedComposition.bounty_not_claimable", "EQUIVALENT",
  "statement text unchanged; TypedChainTrace steps now commit with reaping and carry StepScope: " + _FUNDS +
  "; core_wave_handlers still hypothesis-free"),
 ("TypedComposition.vault_never_insolvent", "EQUIVALENT",
  "statement text unchanged; TypedChainTrace steps now commit with reaping and carry StepScope: " + _FUNDS),
 ("TypedComposition.no_unauthorized_outflow", "EQUIVALENT",
  "core_compiled_trace_no_unauthorized_outflow text unchanged; TypedChainStep carries StepScope: " + _FUNDS),
 ("TypedComposition.programAgaveTrace_vault_never_insolvent", "EQUIVALENT",
  "programAgaveTrace_preserves_globalInv (TypedChainComposition.lean:603) now concludes `∃ log, TypedChainTrace w log c0 cN ∧ "
  "w.FrozenAlong StepRec.post log c0 cN` instead of `w.Frozen c0 cN`. " + _LIFE + "; VaultScopedTrace reaches TxVaultScope: " + _FUNDS),
 ("TypedEntrypointDispatch.core_entrypoint_protocol", "EQUIVALENT",
  "scope : TxVaultScope now includes funding; per-step w.Frozen is survival-guarded. " + _FUNDS + "; " + _LIFE),
 ("TypedWindDownTrace.op13_clearDeadLeg_constructive", "EQUIVALENT", "PromiseCoreCranksFwd.lean:387 " + _FWD),
 ("TypedWindDownAndLiveness.op14_startWindDown_constructive", "EQUIVALENT", "PromiseCoreWindDownFwd.lean:62 " + _FWD),
 ("TypedWindDownAndLiveness.op16_resolveMarket_constructive", "EQUIVALENT", "PromiseCoreWindDownFwd.lean:345 " + _FWD),
 ("TypedWindDownAndLiveness.op17_claimResolved_constructive", "EQUIVALENT", "PromiseCoreCranksFwd.lean:551 " + _FWD),
 ("TypedCloseAccountExists.op19_closeAccount_dispatch_exists", "EQUIVALENT", "op19_closeAccount_constructive "
  "(PromiseCoreWindDownFwd.lean:136): no premise added; " + _CLOSE),
 ("TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists", "EQUIVALENT", "op19_closeAccount_constructive "
  "(PromiseCoreWindDownFwd.lean:136): no premise added; " + _CLOSE),
 ("TypedVaultCancelExists.vault_cancel_dispatch_exists", "STRONGER", "vault_cancel_withdraw_exists "
  "(PromiseVaultDelayedExitFwd.lean:889) gains `funded : Funded c (exitMetas vault receipt owner ow tail)`; NARROWED: exitMetas "
  "(:66) makes owner writable when ow and admits an arbitrary tail, so a cancel listing an unfunded/nonexistent writable owner "
  "or tail account (Agave-valid) is no longer covered; user-avoidable (tail = [], fee-paying owner); conclusion unchanged"),
 ("TypedInsCancelExists.ins_cancel_dispatch_exists", "STRONGER", "ins_buf_cancel_exists "
  "(PromiseInsBufDelayedExitFwd.lean:237) " + _FWD + "; conclusion unchanged"),
 ("TypedSimpleSpecs.handleCloseAccount_spec", "STRONGER", "no premise added; " + _CLOSE),
 ("TypedSimpleSpecs.handleInitPortfolio_spec", "EQUIVALENT",
  "gains `funded : ExistingFunded c metas` (AbstractSimpleSpecs.lean:195; lean-svm ExitViewAuto.lean@8fc86db:190); "
  "initPortfolio_effect conclusion text unchanged. Pre-state, forced by reaping, true of every Agave state: accepted"),
 ("TypedVaultSpecs.handleDepositCollateral_spec", "EQUIVALENT",
  "section now `include ... funds` (TransferFunds c metas, AbstractVaultSpecsCollateral.lean section variable); conclusion "
  "unchanged. Pre-state, forced by reaping, true of every Agave state: accepted"),
 ("TypedVaultSpecs.handleDepositCollateral_complete", "STRONGER",
  "gains `funds : TransferFunds c metas` via include (accepted, as handleDepositCollateral_spec); reachable SplPostGen gains "
  "`credit` (AbstractToken2022VaultCpiTypes.lean:166: pre SPL balance + amount = post SPL balance of the destination slot)"),
 ("TypedVaultSpecs.handleWithdrawCollateral_spec", "EQUIVALENT",
  "gains `funds : TransferFunds c metas` via include; conclusion unchanged. Accepted (pre-state, forced by reaping, Agave-true)"),
 ("TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws", "EQUIVALENT",
  "handleWithdrawInsurance_gen now `(marketTransfers hB hPol hNe22 funds).insurance`: + TransferFunds (accepted); "
  "MarketTransferSpecs unchanged; law_withdraw fingerprint unchanged"),
 ("TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws", "EQUIVALENT",
  "handleWithdrawInsurance_gen now `(marketTransfers hB hPol hNe22 funds).insurance`: + TransferFunds (accepted); "
  "MarketTransferSpecs unchanged; law_withdraw fingerprint unchanged"),
 ("TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws", "STRONGER",
  "core_op_mktStepLaws (PromiseCoreMktInsLaw.lean:145): hScope VaultSeedScope -> StepScope; " + _FUNDS + "; conclusion unchanged"),
 ("TypedCertifiedIncentivesModule.entry_ok_iff", "EQUIVALENT",
  "dispatch_eq_of_opcode unchanged; certified_incentivesModule_claimEpoch_sound: " + _ELFB),
 ("TypedCertifiedInsuranceModule.entry_ok_iff", "EQUIVALENT",
  "dispatch_eq_of_opcode unchanged; certified_insuranceModule_withdraw_sound: " + _ELFB),
 ("TypedCertifiedPercolatorVault.entry_ok_iff", "EQUIVALENT",
  "dispatch_eq_of_opcode unchanged; certified_percolatorVault_withdraw_sound: " + _ELFB),
]
for _old, _v, _why in _AB:
    _o, _n, _pv, _pr = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v, _PB + _why + " || prior: " + _pr[:400])
# Insurance/buffer exit WEAKER rows: residual refreshed (b238c4d), still WEAKER.
for _old in ["TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        _PB + "residual refreshed: PromiseInsBufWithdrawFwd.linked_withdraw (:667 at 1618a1f) now also concludes the classic SPL "
        "destination credit (b.acct dest).splAmount + exitAmount = committed splAmount, but only under CoreReady.callee "
        "(:446 at 1618a1f, the nested Core call returns (0, prop): ASSUMED), FundedSite (:506, funding on the existential site state), "
        "Registered (:602), Core in `linked`, classic token program, nonDup/size-165 destination and three post-state survival "
        "facts each for market and destination (lamports != 0, owner, data length). Registered.installed is now derived "
        "(CfgEq through serializeTxWithLinkedCpi). Still WEAKER: nested success assumed, not ELF-level, conditional "
        "conclusions. 1618a1f: delayed_settlement (PromiseInsBufWithdrawFwd.lean:746) chains the committed request ExitStep, the wait "
        "and Settlement (:641) priced by quote (:723) against the request-time cap; it inherits every Settlement premise and takes "
        "Entry (:94) and a positive quote on the post-wait serialized state || " + _r[:600])
# Vault exit WEAKER rows: residual refreshed (6501db9 dust_burn), still WEAKER.
for _old in ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
             "TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        _PB + "residual refreshed: Ready.payable / Ready.value dropped; PromiseVaultPayFwd.dust_burn (:594) proves handler "
        "success plus Debited for a zero quote with no transfer; paying_reaches_core (:605) now takes `pos : pay > 0`. "
        "AtCore.finish (:623) still assumes `called` (the signed Core transfer succeeds), `fits` and `safe` on the post-CPI "
        "state; MarketChecks (:198) is still discharged only for idle portfolios (Ready.idleChecks :207). Still WEAKER for "
        "positive payouts || " + _r[:600])

# ---------------- 1618a1f..cee92d2 (vault linked classic SPL credit; lean-svm 21c4b19 -> cc4cd05) ----------------
# Review: proof-ledger/REVIEW-cee92d2.md. Checker before and after: 21 same, 0 changed, 0 missing-unreviewed, 193 ok,
# 546 WEAKER (no fingerprint moved). No program-source or ELF-pin change; lean-svm cc4cd05 is one additive commit (CpiTrail.lean).
# Vault exit WEAKER rows: residual refreshed, still WEAKER (nested Core success assumed via Admitted; gate assumed via ExitGate).
for _old in ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
             "TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        "cee92d2 re-review: residual refreshed: PromiseVaultPayFwd.linked_withdraw (:864) now goes from "
        "serializeTxWithLinkedCpi to executeChainTxnWithLinkedCpi commit and concludes the exact classic SPL destination "
        "credit (b.acct dest).splAmount + quote = committed splAmount (quote = pay, the capped pro-rata amount), source "
        "PercolatorVault.dispatch level (not ELF). `called` is REDUCED, not discharged: TypedVaultCpiForward.transfer (:227) "
        "proves staging, trail walk, PDA signer and marshalling; nested Core success is the premise Admitted "
        "(TypedVaultCpiForward.lean:202, used at PromiseVaultPayFwd.lean:849), the vault analog of CoreReady.callee. "
        "`fits`/`safe` are renamed ExitGate (:836), still a post-CPI premise (:853); AtCore.finish (:630) unchanged. "
        "MarketChecks still a premise (:866), discharged only by Ready.idleChecks (:209); no idle corollary. New "
        "undischarged premises on the existential site/staged state: Accounts (TypedVaultCpiForward.lean:212), "
        "site.cpiHandler = runtime and pid in site.linkedCalleeProgs (:846; insurance derives both via CfgEq, vault AtCore "
        ":537 has none), Registered (:847), CalleeFunds (:849); plus limit (:867), classic/WritableSlot/size 165 "
        "(:869-870) and three destination survival facts (:872-874). No commit-level share/receipt, portfolio-capital or "
        "DEX-vault debit (old WithdrawPost had dexVault - payout). Old EndToEndVaultHyps derived nested Core success "
        "from entry-state facts; still WEAKER || " + _r[:600])

# ---------------- cee92d2..8194adf (shared queue/market/certified-dispatch proofs, vault request->payout trace;
# lean-svm cc4cd05 -> 52e4483) ----------------
# Review: proof-ledger/REVIEW-f216be7.md (covers 8194adf and f216be7). Checker before: 21 same, 0 changed, 5 missing-unreviewed, 188 ok, 546 WEAKER.
# f216be7 (lean-svm 52e4483 -> ce3aca1, additive: ExitInput guards + Compiler/HostCompatibility): no fingerprint moved; pins regenerated at f216be7.
# lean-svm cc4cd05..52e4483 is additive only (CheckedDispatch +21: checked_dispatch macro + seq_ok; ExitInput.lean +53 new;
# Token2022Transfer.lean +543 new, relocated from AbstractToken2022VaultCpi with Fin 7 -> Fin count and slot 6 -> `token`).
_PC = "8194adf re-review (lean-svm cc4cd05->52e4483): "
_CDM = ("dispatch_eq_of_opcode is now generated by the lean-svm `checked_dispatch` command (CheckedDispatch.lean@52e4483:405-417), "
        "whose `route` expansion `theorem eq : Dispatches program rows bad := @dispatchRows_eq rows bad` is text-identical to the "
        "deleted Percolator theorem (rows and bad unchanged); it is invisible to the text indexer, so the row is re-pinned to the "
        "*_sound theorem only (fingerprint unchanged since cee92d2). runEntry_ok_iff (:47) / handler_ok_of_entry (:59) untouched")
_8A = [
 ("TypedCertifiedGovernanceModule.entry_ok_iff", ["TypedCertifiedGovernanceModule.certified_governanceModule_lock_sound"]),
 ("TypedCertifiedIncentivesModule.entry_ok_iff", ["TypedCertifiedIncentivesModule.certified_incentivesModule_claimEpoch_sound"]),
 ("TypedCertifiedInsuranceModule.entry_ok_iff", ["TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_sound"]),
 ("TypedCertifiedPercolatorVault.entry_ok_iff", ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_sound"]),
]
for _old, _news in _8A:
    _o, _n, _pv, _pr = [r for r in R if r[0] == V + _old][-1]
    add(_old, _news, "EQUIVALENT", _PC + _CDM + " || prior: " + _pr[:400])
_old = "TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws"
_o, _n, _pv, _pr = [r for r in R if r[0] == V + _old][-1]
add(_old, ["PromiseCoreMktInsLaw.core_op_mktStepLaws", "PromiseCoreMktInsLaw.market_post"], "STRONGER",
    _PC + "core_op_mktStepLaws (PromiseCoreMktInsLaw.lean:201) restated as `forOp w o (MktInsStepLaw ∧ MktBufStepLaw)`; "
    "forOp is a local notation for the abbrev MarketLaw (:188), which unfolds to the cee92d2 binders in the same order "
    "(AgaveTxBounds, w.Inv c, CpiPolicyAgave, Token2022NoOwnerEscalation, ExtendedSignerOk, StepScope o c metas, handler run, "
    "c.accts k, commitTx ... k) with the same conclusion; proof moved into market_post (:145, a HandlerPost statement). "
    "Definitionally equal; no premise added || prior: " + _pr[:400])
# Vault exit WEAKER rows: residual refreshed (8194adf delayed_settlement), still WEAKER.
for _old in ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
             "TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        _PC + "residual refreshed: PromiseVaultPayFwd.delayed_settlement (:937) chains vault_request_withdraw_exists (committed "
        "request ExitStep from an idle receipt), advanceSlot to exactly ticket.unlock with no other transaction, and "
        "linked_withdraw (:867); it DERIVES Ready.covered/allotted/reserved/mature (ticket_ready :917) and concludes "
        "quote <= proRata(burn, ticket.exitCap, ticket.pending) against the request-time cap. Still assumed on the post-wait "
        "serialized state: Entry (:103, incl. ExitInput), MarketChecks (:196, discharged only by Ready.idleChecks :205), "
        "trailCount <= MAX_LEGS, op=3, quote>0, classic token, WritableSlot/size 165; Settlement (:857) is the unchanged "
        "Paid (:838) conclusion: Accounts, site.cpiHandler = runtime, linkedCalleeProgs membership, Registered, CalleeFunds, "
        "Admitted (nested Core success, TypedVaultCpiForward.lean:200), ExitGate (:830) and three destination survival facts. "
        "Source-level dispatch, not ELF; no commit-level receipt/capital/DEX-vault debit. Still WEAKER || " + _r[:600])

# ---------------- f216be7..33dcebd (b6cec87 LedgerTrace / FundedSite-from-ledger; 33dcebd survival facts;
# lean-svm ce3aca1 -> 5219241 -> a942c29, additive: AccountFunding, CpiFunding, CpiHeader) ----------------
# Review: proof-ledger/REVIEW-33dcebd.md. Checker at b6cec87 and 33dcebd: 21 same, 0 changed, 0 missing-unreviewed,
# 193 ok, 546 WEAKER (no fingerprint moved). Insurance/buffer exit WEAKER rows: residual refreshed, still WEAKER.
_PD = "b6cec87..33dcebd re-review (lean-svm ce3aca1->a942c29): "
for _old in ["TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        _PD + "residual refreshed: the six post-commit survival antecedents (market and classic SPL destination: "
        "lamports != 0, owner, data length) are DELETED from Payment (PromiseInsBufWithdrawFwd.lean:682) and derived in "
        "linked_withdraw (:732) via final_header (:712) from PromiseLinkedCoreCpi.debit_headers (:375: callee commitTx keeps "
        "both records, lean-svm CpiHeader.writeback carries them through signed writeback); no premise added. "
        "Settlement.of_ledger (:704) discharges FundedSite from LedgerFunds + CallKeys but has no caller. Still assumed: "
        "CoreReady.callee (:437, nested Core success), FundedSite in the shipped Settlement (:697)/delayed_settlement (:812), "
        "Registered, Core in `linked` + classic token + nonDup/size-165 destination for the credit. Source-level, not ELF. "
        "Still WEAKER || " + _r[:600])

# ---------------- 33dcebd..329a9a1 (nested Core success derivable for insurance/buffer withdrawals;
# lean-svm a942c29 -> bf70fd8: signed SPL transfer + zero-growth writeback inside linked calls) ----------------
# Review: proof-ledger/REVIEW-329a9a1.md. Checker before and after: 21 same, 0 changed, 0 missing-unreviewed,
# 193 ok, 546 WEAKER (no fingerprint moved). Insurance/buffer exit WEAKER rows: residual refreshed, still WEAKER
# (CoreReady.callee derivable only via the uncalled Settlement.of_inputs from intermediate-state DebitInputs).
_PE = "33dcebd..329a9a1 re-review (lean-svm a942c29->bf70fd8): "
for _old in ["TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        _PE + "residual refreshed: CoreReady.callee (PromiseInsBufWithdrawFwd.lean:440, nested Core success) is now DERIVABLE "
        "by CoreCaller.ready (:636) / Settlement.of_inputs (:755) via PromiseCoreDebitFwd.invoke (:294: real Core opcode 9/25 "
        "run, rfl-checked against handleWithdrawInsurance/Buffer, signed classic SPL transfer, depth_success), but of_inputs has "
        "NO caller: linked_withdraw (:785) and delayed_settlement (:865) are unchanged and still conclude Settlement (:738) with "
        "CoreReady -> and FundedSite ->. of_inputs premises: PRE LedgerFunds c + CallKeys; CFG Registered; MID CoreCaller (:426, "
        "site state) and DebitInputs (:630: marshal bounds/sizes on the CPI wire, Checks (PromiseCoreDebitFwd.lean:73) and "
        "TransferInputsGeneral/PDA (:173) on the marshalled and staged callee state, incl. runtime direct-diff baseline, "
        "non-native, classic SPL only). Intermediate-state premises fail rule 1; delayed path lacks LedgerFunds next. "
        "Source-level, not ELF; no non-vacuity witness. Still WEAKER || " + _r[:600])

# ---------------- 329a9a1..efc1e78 (65e5493 native backing from the seven classic SPL Core vault transfers,
# vault destination survival derived; efc1e78 scripts/DispatchStatements.lean; lean-svm bf70fd8 -> 53bd4be, additive) ----------------
# Review: proof-ledger/REVIEW-efc1e78.md. Checker before: 21 same, 0 changed, 1 missing-unreviewed (stale replacement
# AbstractVaultSpecs.handleDepositCollateral_complete: reachable SplPostGen gained `accounting`), 192 ok, 546 WEAKER.
_PF = "329a9a1..efc1e78 re-review (lean-svm bf70fd8->53bd4be): "
_o, _n, _pv, _pr = [r for r in R if r[0] == V + "TypedVaultSpecs.handleDepositCollateral_complete"][-1]
add("TypedVaultSpecs.handleDepositCollateral_complete", [x.replace(V, "") for x in _n], "STRONGER",
    _PF + "statement, section context and every other reachable def unchanged; reachable SplPostGen "
    "(AbstractToken2022VaultCpiTypes.lean:144, in the conclusion via VaultResult/PostGen.spl under b.key 6 = splTokenProgId) gains "
    "`accounting : (b.acct 0).data.size != 165 -> (b.acct 1).data.size != 165 -> NativeAccounting c (commitTx c metas signers post)` "
    "(:169-170), proved in finalizeGen (AbstractVaultSpecsFinalize.lean:553-579) from lean-svm SplTransferPostGen.reserves / "
    "ReserveKept.readback / NativeAccounting.of_transfers (AccountFunding.lean@53bd4be:143-191, additive, built only from existing "
    "SplTransferPostGen fields) and the extended tok_commit readback (splIsNative, lamports). No premise added || prior: " + _pr[:400])
for _old in ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
             "TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        _PF + "residual refreshed: the three destination survival antecedents (post lamports != 0, owner, data length) are "
        "DELETED from the vault Settlement (PromiseVaultPayFwd.lean:848) and concluded as CpiHeader.Live (derived in linked_withdraw "
        ":856 via paid_change's PromiseLinkedCoreCpi.linked_core_credit Live conjunct and lean-svm CpiHeader.Live.before_call/of_slot); "
        "no premise added. Still assumed in Paid (:829): accounts, site.cpiHandler = runtime, linkedCalleeProgs membership, "
        "Registered, CalleeFunds and Admitted (nested Core success) on the existential site/staged state, ExitGate; plus Entry/"
        "MarketChecks/limit/op/classic/WritableSlot/size 165 on the post-wait state. No vault twin of Settlement.of_inputs. "
        "Source-level, not ELF. Still WEAKER || " + _r[:600])

# ---------------- efc1e78..7bc5673 (7497164 native accounting for eleven direct Core handlers, LedgerTrace.handler;
# 7bc5673 insurance CoreCaller derived from PoolSigner, Settlement restated through of_inputs; lean-svm 53bd4be -> 82342d3) ----------------
# Review: proof-ledger/REVIEW-7bc5673.md. Checker before: 21 same, 0 changed, 1 missing-unreviewed (stale replacement
# PromiseCoreWaveHandlersTrade.sweep_dust_spec: section context dropped the unused `{retire : Bool}`), 192 ok, 546 WEAKER.
_PG = "efc1e78..7bc5673 re-review (lean-svm 53bd4be->82342d3): "
_o, _n, _pv, _pr = [r for r in R if r[0] == V + "TypedResolveWinnerHaircut.compiled_sweep_resolved_fields"][-1]
add("TypedResolveWinnerHaircut.compiled_sweep_resolved_fields", [x.replace(V, "") for x in _n], _pv,
    _PG + "sweep_dust_spec statement text and reachable def fingerprints unchanged; the only change is the section `variable` "
    "line (PromiseCoreWaveHandlersTrade.lean, TradeKey section) dropping the implicit `{retire : Bool}` (TradeKey now takes the "
    "op `o`); the statement never mentions retire, so it was never a binder. Still " + _pv + " || prior: " + _pr[:500])
for _old in ["TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        _PG + "residual refreshed: Settlement (PromiseInsBufWithdrawFwd.lean:811) is now `exists site, AtCore and (LedgerFunds c -> "
        "CallKeys b -> PoolSigner b start -> DebitInputs .. site -> Payment)`; CoreReady -> and FundedSite -> are GONE and "
        "linked_withdraw (:830) / delayed_settlement (:910) go through Settlement.of_inputs (:817): CoreCaller from PRE PoolSigner "
        "(:690, pool PDA seeds/off-curve/non-executable on the input ledger) via PoolSigner.staged (:706), nested Core success via "
        "CoreCaller.ready (:634), FundedSite via fundedSite_of_ledger (:763). Still assumed: MID DebitInputs (:628: for every CPI wire "
        "state u, PromiseCoreDebitFwd.Inputs (:318) = marshal bounds/sizes on u.mem, Checks (:77, 23 fields) on the marshalled callee "
        "input, Payment.accounts TransferInputsGeneral (:222) on the ledger-staged state, vault PDA on the callee input); CFG "
        "Registered (:616). Delayed path: LedgerFunds/CallKeys/PoolSigner/Entry are on the post-wait chain `next`, not the journey "
        "pre-state. Source-level, not ELF. Still WEAKER || " + _r[:600])

# ---------------- 7bc5673..7666726 (callee packet bounds derived; SPL checks moved to Core entry and transported across the
# three Core debits; lean-svm 82342d3 -> fb595e2) ----------------
# Review: proof-ledger/REVIEW-7666726.md. Checker before: 21 same, 0 changed, 0 missing-unreviewed, 193 ok, 546 WEAKER.
_PH = "7bc5673..7666726 re-review (lean-svm 82342d3->fb595e2): "
for _old in ["TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, [x.replace(V, "") for x in _n], _v,
        _PH + "residual refreshed: Settlement (PromiseInsBufWithdrawFwd.lean:821) unchanged in shape; DebitInputs (:628) is now a "
        "structure: stackOk (:629, CFG: Core key from start slot 9 not on caller::stack unless it is the caller; = "
        "isIndirectReentrancy) and size (:630, PRE: forwarded slot dataLen <= MAX on start) are entry facts; marshal bounds and "
        "wire info sizes are DERIVED (lean-svm marshal_bounds / info_sizes, PromiseCoreDebitFwd.lean:359, IBW:650). Still MID: "
        "accounts (:631) = for every CPI wire state u, PromiseCoreDebitFwd.Inputs (:336) on the marshalled callee input: Checks "
        "(:77, 23 fields) and Payment (:234) = 3 new CallerSlotCert (source/mint/dest) + TransferInputsGeneral now at Core entry "
        "(no longer after the three ledger writes; transported by lean-svm owned_transfer) + vault PDA derived/curve. Delayed "
        "path: LedgerFunds/CallKeys/PoolSigner/Entry/DebitInputs on the post-wait chain `next`. No concrete witness. Source-level, "
        "not ELF. Still WEAKER || " + _r[:600])

# ---------------- 7666726..fea4a5d (Op 14 functional contract + generic HandlerContract.refines; Admitted / signed_one
# shared in lean-svm; lean-svm fb595e2 -> 4674001) ----------------
# Review: proof-ledger/REVIEW-fea4a5d.md. Checker before and after: 21 same, 0 changed, 0 missing-unreviewed, 193 ok, 546 WEAKER.
_PH = "7666726..fea4a5d re-review (lean-svm fb595e2->4674001): "
_last = {r[0]: r for r in R}
for _o, _n, _v, _r in [r for r in _last.values() if r[2] == "WEAKER" and "story S09" in r[3]]:
    add(_o, _n, _v,
        _PH + "NOT restored. New for Op 14 only: WindDown.permissionless (PromiseWindDown.lean:34, pre-state premises, over the "
        "functional contract) + windDown_refines (RefineWindDown.lean:139: under LocalTxSetup + tag, compiled success <-> "
        "contract Enabled and committed account DB = contract commit, fixed 1-account unsigned shape). Op 14 forward already "
        "existed (row op14_startWindDown_constructive EQUIVALENT). Ops 10, 13 losing/mixed, 16 totalPosPnl=0, 17 full sweep, "
        "7 outage, composed drain/resolve/claim, genesis-to-exit and multi-market outage exit are untouched; nothing consumes "
        "windDown_refines (no trace/Inv bridge). Still WEAKER || " + _r[:600])
for _old, _line in [
        ("TypedWindDownAndLiveness.op14_startWindDown_constructive",
         "moved PromiseCoreWindDownFwd.lean:62 -> RefineWindDown.lean:149, statement text and fingerprint identical (same "
         "namespace); proof now takes enabledness from WindDown.permissionless(.1) and runs private windDown_forward. Stronger "
         "companion windDown_refines (RefineWindDown.lean:139: success <-> Enabled + whole-DB commit, no Funded) does not give "
         "the AgavePolicy step or Market.readBytes form, so it is recorded, not remapped"),
        ("TypedWindDownAndLiveness.op16_resolveMarket_constructive",
         "position only: PromiseCoreWindDownFwd.lean:345 -> :262 (Op 14 block moved out); statement unchanged"),
        ("TypedCloseAccountExists.op19_closeAccount_dispatch_exists",
         "position only: PromiseCoreWindDownFwd.lean:136 -> :53; statement unchanged"),
        ("TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists",
         "position only: PromiseCoreWindDownFwd.lean:136 -> :53; statement unchanged")]:
    _o, _n, _v, _r = _last[V + _old]
    add(_old, _n, _v, _PH + _line + " || " + _r[:600])

# ---------------- fea4a5d..2a0b1bc (insurance CancelWithdraw functional contract; lean-svm 4674001 -> 8a5c936:
# word-store encoder, Validates.of_runs, checked-ELF lift) ----------------
# Review: proof-ledger/REVIEW-2a0b1bc.md. Checker before: 21 same, 0 changed, 1 missing-unreviewed (stale pin below),
# 192 ok, 546 WEAKER; after: 21 / 0 / 0 / 193 / 546.
_PH = "fea4a5d..2a0b1bc re-review (lean-svm 4674001->8a5c936): "
_last = {r[0]: r for r in R}
_o, _n, _v, _r = _last[V + "TypedInsCancelExists.ins_cancel_dispatch_exists"]
add("TypedInsCancelExists.ins_cancel_dispatch_exists", _n, _v,
    _PH + "ins_buf_cancel_exists (PromiseInsBufDelayedExitFwd.lean:315) statement text identical; fingerprint moved only "
    "because its section ctx gained local notations cm/cs/en (en names cancelContract, which pulls cancelContract / cancelFields, InsuranceContract.lean:33/28, into the tracked closure; explain_tdeps); the new opens (HandlerContract, DoStep, LeanSVM.Input) define none of the statement identifiers; "
    "InsReceipt / recOf / cancelMetas moved verbatim to InsuranceContract.lean in the same namespace. Verdict kept. "
    "Stronger companion cancel_refines (:307): under LocalTxSetup + tag only (no Funded, no Signed policy), for metas "
    "[receipt w, owner] and ANY signer list, compiled success <-> (owner signs, receipt program-owned, size, magic, stored "
    "owner = owner) and committed DB = contract commit (all five receipt words, every other byte kept) || " + _r[:600])
_o, _n, _v, _r = _last[V + "TypedCancelRequeue.ins_cancel_request_exists"]
add("TypedCancelRequeue.ins_cancel_request_exists", _n, _v,
    _PH + "cancel half now has the contract refinement cancel_refines; the re-request half (RequestWithdraw, RequestReady / "
    "live market) is untouched. Still WEAKER || " + _r[:600])

# ---------------- 2a0b1bc..de890ba (contract Outcome -> CompiledPercolator6Step.companion + LedgerFunds for
# Ins CancelWithdraw; lean-svm 8a5c936 -> c65f8d4: Outcome.protects / Outcome.native / Outcome.ledger) ----------------
# Review: proof-ledger/REVIEW-de890ba.md. Checker before and after: 21 same, 0 changed, 0 missing-unreviewed, 193 ok, 546 WEAKER.
_PH = "2a0b1bc..de890ba re-review (lean-svm 8a5c936->c65f8d4): "
_last = {r[0]: r for r in R}
for _o, _n, _v, _r in [r for r in _last.values() if r[2] == "WEAKER" and "#220 Stage 1 checked" in r[3]]:
    add(_o, _n, _v,
        _PH + "NOT restored. New: cancel_step (Promise6ProgCompiledRefinement.lean:833) builds the .companion step for "
        "Ins CancelWithdraw, committed OR rejected, fixed metas [receipt w, owner], any signers, no Funded / Signed policy, "
        "with CoreRely and LedgerFunds next derived from LedgerFunds c via generic contract_rely / contract_step (:802/:818), "
        "applicable only to contracts whose call tree avoids Core and SPL (HandlerContract.Foreign). Committed local queue "
        "steps already had a derived rely (local_rely :682 / queue_refines :723, pre-existing); every Core- or SPL-calling "
        "companion handler still needs the rely as a premise (#220 Stage 2). No trace threads LedgerFunds through companion "
        "steps (LedgerTrace has no companion constructor; cancel_step has zero consumers); nothing about pool NAV / buffer "
        "cash / shares is stated. Still WEAKER || " + _r[:600])
_o, _n, _v, _r = _last[V + "TypedCancelRequeue.ins_cancel_request_exists"]
add("TypedCancelRequeue.ins_cancel_request_exists", _n, _v,
    _PH + "cancel half additionally embedded as a six-program step (cancel_step, :833: CoreRely + LedgerFunds next, also for "
    "rejected attempts); re-request half (RequestWithdraw / RequestReady) untouched. Still WEAKER || " + _r[:600])

# ---------------- de890ba..5ba449b (RequestWithdraw as a HandlerContract: request_enabled / validate_request /
# request_refines / request_step; lean-svm c65f8d4 -> a0e812a: Contract.execute_words) ----------------
# Review: proof-ledger/REVIEW-5ba449b.md. Checker before: 21 same, 0 changed, 2 missing-unreviewed, 191 ok, 546 WEAKER.
_PH = "de890ba..5ba449b re-review (lean-svm c65f8d4->a0e812a): "
_last = {r[0]: r for r in R}
_o, _n, _v, _r = _last[V + "TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId"]
add("TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId", _n, "STRONGER",
    _PH + "AbstractInsuranceSpecs.lean:964 statement gains two conclusion conjuncts on any successful compiled run: "
    "owner is a signer (readU8 owner+accIsSignerOffset != 0) and the receipt had no pending request "
    "(pendingWithdrawShares = 0) in the pre-state; every other conjunct, every hypothesis, the section ctx and the "
    "transitive def hash are unchanged (explain_tdeps empty). Was EQUIVALENT to the 1fe22d9 row, now strictly STRONGER. "
    "Consumers: validate_request (backward half of the new request contract) and "
    "insuranceModule_requestWithdraw_mismatched_marketId_zero_cap (pattern widened only) || " + _r[:600])
_o, _n, _v, _r = _last[V + "TypedInsCancelExists.ins_cancel_dispatch_exists"]
add("TypedInsCancelExists.ins_cancel_dispatch_exists", _n, _v,
    _PH + "ins_buf_cancel_exists (PromiseInsBufDelayedExitFwd.lean:326) statement text and section ctx identical; the "
    "fingerprint moved only because cancelFields (InsuranceContract.lean:33) is now `queueFields 0 0 0 0 ++ "
    "[(startSlot, slot)]` with queueFields (:29) the same four (offset, value) pairs in the same order, i.e. the identical "
    "five-element Words list (explain_tdeps: cancelFields, queueFields only). Verdict kept || " + _r[:600])
_o, _n, _v, _r = _last[V + "TypedCancelRequeue.ins_cancel_request_exists"]
add("TypedCancelRequeue.ins_cancel_request_exists", _n, _v,
    _PH + "re-request half is now also contract-built (request_refines PromiseInsBufDelayedExitFwd.lean:434, "
    "request_step Promise6ProgCompiledRefinement.lean:845) but only under RequestReady (live matching market, no "
    "overflow); the old InsReqPrep / ReqHyps dead-market (cap 0) branch is still not covered, and no theorem composes "
    "cancel_step with request_step. Still WEAKER || " + _r[:600])
_o, _n, _v, _r = _last[V + "TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists"]
add("TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists", _n, _v,
    _PH + "request_refines (PromiseInsBufDelayedExitFwd.lean:434) adds exact commit-or-rollback for opcode 4 over the "
    "fixed 4-meta shape, any signers, no Funded / Signed policy, but still requires RequestReady (live market: "
    "mktOwn = core, magic, marketId; navFit / capFit / slotFit). The old ReqHyps closed-market cap-0 commit and the "
    "arbitrary-input SvmState shape remain uncovered (PROOFS.md:1526 'does not cover closed or replaced markets'). "
    "Still WEAKER || " + _r[:600])

# ---------------- 5ba449b..8d2d566 (insurance queue refinements consume cancel_step / request_step; contract steps take
# ExistingFunded and return LedgerFunds c -> LedgerFunds next; cancel_checked ELF lift; lean-svm a0e812a -> 91c5254) ----------------
# Review: proof-ledger/REVIEW-8d2d566.md. Checker at 8d2d566 before: 21 same, 0 changed, 0 missing-unreviewed, 193 ok, 546 WEAKER.
_PH = "5ba449b..8d2d566 re-review (lean-svm a0e812a->91c5254): "
_last = {r[0]: r for r in R}
_o, _n, _v, _r = _last[V + "TypedCancelRequeue.ins_cancel_request_exists"]
add("TypedCancelRequeue.ins_cancel_request_exists", _n, _v,
    _PH + "insurance_cancel_refines / insurance_request_refines (Promise6ProgCompiledRefinement.lean:899/873) now take "
    "their six-program step from cancel_step / request_step and add `LedgerFunds c -> LedgerFunds y` and the exact "
    "contract commit; cancel_checked (PromiseInsBufDelayedExitFwd.lean:344) lifts cancel to the pinned ELF under an "
    "assumed CheckedArtifact + CheckedCursorRuntimeObligations. Still no theorem composes cancel with re-request, "
    "re-request is still RequestReady-only (no dead-market branch), and the queue refinements have no consumer. Still WEAKER || " + _r[:600])

# ---------------- 8d2d566..483c8ae (a779a14 Guard/Verified cancel proof; 0441e7f audit printer; 483c8ae CancelWithdraw
# generated from RecordAction cancelAction, contract = Record.model cancelAction; lean-svm 91c5254 -> d83216b -> 094a37f) ----------------
# Review: proof-ledger/REVIEW-483c8ae.md. Checker at 483c8ae before: 21 same, 1 changed, 3 missing-unreviewed, 189 ok, 546 WEAKER.
_PH = "8d2d566..483c8ae re-review (lean-svm 91c5254->094a37f): "
_HC = ("handleCancelWithdraw (InsuranceModule.lean:848) is now `cancelAction.runEntry getClockSlot input`; unfolded "
       "(lean-svm RecordAction.lean runEntry/signedRecord) it is the same SolanaM program: parseStrict2 with PErr.aliasedAccounts, "
       "then require writable(receipt)/invalidAccountData, signer(owner)/missingRequiredSignature, owner==progId/illegalOwner, "
       "dataLen==136/invalidAccountData, loadU32 at offset 0 (= InsRecOff.magic)==MAGIC_INS_RECPT/PErr.invalidMagic, "
       "stored owner==owner key/PErr.ownerMismatch, then getClockSlot, stores pending,requestSlot,unlock,exitCap:=0, startSlot:=slot in "
       "that order, log64 EVT_INS_CANCEL_WITHDRAW slot. TypedCertifiedInsuranceModule pin unchanged (27976 B, 2bfb6190..; build step 2b "
       "enforces; not rebuilt by us). Note: the indexer's tclosure stops at handleCancelWithdraw (cancelAction / runEntry not followed), "
       "so the fingerprint no longer covers the field list or error codes; the ELF sha pin is the guard")
_last = {r[0]: r for r in R}
for _row in ("TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot",
             "TypedInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v,
        _PH + "AbstractInsuranceSpecs.lean:945 statement text identical (only the proof now unfolds RecordAction.runEntry/"
        "signedRecord/cancelAction/Writes); the reachable-def diff is handleCancelWithdraw (body) and EVT_INS_CANCEL_WITHDRAW "
        "(no longer reached by the indexer). " + _HC + ". EQUIVALENT-under-program-change, verdict kept || " + _r[:500])
_o, _n, _v, _r = _last[V + "TypedCertifiedInsuranceModule.entry_ok_iff"]
add("TypedCertifiedInsuranceModule.entry_ok_iff", _n, _v,
    _PH + "certified_insuranceModule_withdraw_sound statement and TypedCertifiedInsuranceModule.lean untouched in the range; "
    "fingerprint moved only via dispatch -> handleCancelWithdraw. " + _HC + ". Verdict kept || " + _r[:500])
_o, _n, _v, _r = _last[V + "TypedInsCancelExists.ins_cancel_dispatch_exists"]
add("TypedInsCancelExists.ins_cancel_dispatch_exists", _n, _v,
    _PH + "ins_buf_cancel_exists (PromiseInsBufDelayedExitFwd.lean:271) statement text identical to 8d2d566:361 (same "
    "LocalTxSetup over cancelMetas, P.Signed, Funded, auth/own/size/magic/mine, same ExitStep + recOf conclusion); proof now goes "
    "through cancel_verified.forward (Record.verify). cancelFields deleted: cancelContract = Record.model cancelAction, whose "
    "words are the same five (offset,value) pairs and whose guard is byte-level size/magic@0/authority@48 (cancel_enabled "
    "statement unchanged, proved by rfl). Tx-shape coverage unchanged (no shape the 8d2d566 statement covered is lost). " + _HC +
    ". Verdict kept || " + _r[:500])

# ---------------- 483c8ae..d1a497b (cancel_safe / request_safe append one enabled insurance queue op to any LedgerTrace
# prefix as an `external` step; lean-svm 094a37f -> 643880a: Outcome.external / keep_credit / LedgerFunds.reap_eq) ----------------
# Review: proof-ledger/REVIEW-d1a497b.md. Checker at d1a497b before: 21 same, 0 changed, 0 missing-unreviewed, 193 ok, 546 WEAKER.
_PH = "483c8ae..d1a497b re-review (lean-svm 094a37f->643880a): "
_TR = ("NOT restored. New: cancel_safe / request_safe (Promise6ProgCompiledRefinement.lean:990/1011) take ANY LedgerTrace "
       "prefix w start log c (idle / external programs whose effect fits the external owner rule, i.e. no Core-CPI companions / "
       "direct Core ops) plus LedgerFunds start "
       "and w.Inv start, derive receipt Funded from LedgerFunds c (receipt_funded :957, no ExistingFunded premise), and append "
       "ONE enabled insurance Cancel / Request as an `external` record logged .idle (local_step :836 via lean-svm "
       "Outcome.external), concluding LedgerTrace w start (log++[step]) y, LedgerFunds y, w.Inv y and GlobalSafe of "
       "insuranceView s y pool (receipt::rs). GlobalSafe at c is a MID premise (s : W free, rs caller-selected, no "
       "Percolator6ChainRel), carried across the one queue step only; nothing threads it across Core / vault / deposit / "
       "withdraw steps. No theorem composes them (cancel->request, request->withdraw), no payout, no pool NAV, "
       "no LpHolding, no buffer cash. cancel_step / request_step / local_step still take ExistingFunded; CoreRely unchanged "
       "for Core-/SPL-calling companions (#220 Stage 2). Still WEAKER || ")
_last = {r[0]: r for r in R}
for _o, _n, _v, _r in [r for r in _last.values()
                       if r[2] == "WEAKER" and "2a0b1bc..de890ba re-review (lean-svm 8a5c936->c65f8d4): NOT restored" in r[3]]:
    add(_o, _n, _v, _PH + _TR + _r[:600])
_o, _n, _v, _r = _last[V + "TypedCancelRequeue.ins_cancel_request_exists"]
add("TypedCancelRequeue.ins_cancel_request_exists", _n, _v,
    _PH + "cancel_safe and request_safe each append one op to an arbitrary funded LedgerTrace prefix, so a caller can chain "
    "cancel then request by hand (re-supplying GlobalSafe, LocalTxSetup, RequestReady incl. live matching market at the "
    "intermediate state), but no theorem states the composition and the re-request half is still RequestReady-only (no "
    "dead-market branch). Still WEAKER || " + _r[:600])

# ---------------- d1a497b..40245d6 (d46f3a6: handleRequestWithdrawK generated from one checked Query.Update
# `requestAction`, request_verified via generic lean-svm Query.Update.verify, request_refines/request_step/request_checked
# on any opcode-4 tx; 40245d6: RequestReady widened to closed/replaced markets via requestCash (cap 0, stale_cap), alias
# rejection alias_error/alias_rollback/alias_checked; lean-svm 643880a -> ef836a4 -> 2bd33f1) ----------------
# Review: proof-ledger/REVIEW-40245d6.md. Checker at 40245d6 before: 21 same, 3 changed, 4 missing-unreviewed, 186 ok, 546 WEAKER.
_PH = "d1a497b..40245d6 re-review (lean-svm 643880a->2bd33f1): "
_HR = ("statement text and section ctx identical at d46f3a6/40245d6 (explain_tdeps: only handleRequestWithdrawK body moved, "
       "plus new reachable Pos / quote / navQuote / requestAction). handleRequestWithdrawK is now "
       "`(requestAction kind).run getClockSlot <slots>`; unfolded (lean-svm Query/QueryUpdate) it is the same SolanaM "
       "program: parseStrict4/aliasedAccounts, require ix.len>=9/invalidInstructionData, writable(receipt), signer(owner), "
       "checkInsPool (Query.specialize ... rfl), receipt owner/size 136/magic/pool/owner, reqShares>0, delay>0, mkt key = "
       "pool.market, totalShares>0, req<=shares, pending==0, the four market reads hoisted eagerly as before, requestNav "
       "(kept @[noinline] via specialize), Math.mulDiv64 req nav tot, getClockSlot, checkedAdd64 slot delay, storeU64 "
       "pending/requestSlot/unlock/exitCap in that order, log64 EVT_INS_REQ_WITHDRAW req unlock cap slot; same error codes "
       "and operand order (verified by unfolding, not built). TypedCertifiedInsuranceModule pin unchanged (27976 B, "
       "2bfb6190..); byte identity not reproduced by us")
_last = {r[0]: r for r in R}
for _row in ("TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer",
             "TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer",
             "TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay",
             "TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PH + _HR + ". Verdict kept || " + _r[:500])
_o, _n, _v, _r = _last[V + "TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId"]
add("TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId", _n, _v,
    _PH + _HR + ". Its old consumer validate_request is deleted (request contract now validated generically by "
    "Query.Update.verify); remaining consumer insuranceModule_requestWithdraw_mismatched_marketId_zero_cap. Verdict kept || "
    + _r[:500])
_o, _n, _v, _r = _last[V + "TypedCertifiedInsuranceModule.entry_ok_iff"]
add("TypedCertifiedInsuranceModule.entry_ok_iff", _n, _v,
    _PH + "certified_insuranceModule_withdraw_sound statement and TypedCertifiedInsuranceModule.lean untouched; fingerprint "
    "moved only via dispatch -> handleRequestWithdrawK. " + _HR + ". Verdict kept || " + _r[:500])
_o, _n, _v, _r = _last[V + "TypedInsCancelExists.ins_cancel_dispatch_exists"]
add("TypedInsCancelExists.ins_cancel_dispatch_exists", _n, _v,
    _PH + "ins_buf_cancel_exists statement text and ctx identical; fingerprint moved only via dispatch -> "
    "handleRequestWithdrawK (explain_tdeps). 40245d6 adds alias_error/alias_rollback (any repeated key among the 2 "
    "required cancel accounts, arbitrary extra accounts, AgaveTxBounds only: exact PErr.aliasedAccounts, chain unchanged). "
    + _HR + ". Verdict kept || " + _r[:500])
_RQ = ("NOT restored; dead-market gap CLOSED, fixed-meta shape gap remains. request_verified "
       "(PromiseInsBufDelayedExitFwd.lean:248, generic lean-svm Query.Update.verify) + request_enabled (S, R) + price "
       "(InsuranceContract.lean:165/206) + ins_buf_request_withdraw_exists (:316, adds Funded + P.Signed): owner signs and "
       "pending = 0 -> compiled dispatch commits exactly the receipt words of requested (exitCap = floor(req*requestCash/"
       "totalShares)), nothing else written. 40245d6 RequestReady no longer requires a live market (matching / requestCash; "
       "stale_cap: exitCap = 0), which closes the old ReqHyps reqLive=false cap-0 branch. Still narrower than ReqHyps: the "
       "new statements fix ms = requestMetas = [pool ro, receipt w, owner ro-signer, mkt ro] with no trailing accounts, so a "
       "tx where the owner is a writable signer (e.g. the fee payer, the CLI's normal shape: Agave serializes message-level "
       "writability) or any extra account is outside; ReqHyps held wherever parseStrict4 succeeded, for any flags; "
       "handleRequestWithdrawK_exists also ranged over any kind (new path fixes kind = pool's byte). Still WEAKER || ")
for _row in ("TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists",
             "TypedInsRequestCloseExists.handleRequestWithdrawK_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PH + _RQ + _r[:500])
_o, _n, _v, _r = _last[V + "TypedCancelRequeue.ins_cancel_request_exists"]
add("TypedCancelRequeue.ins_cancel_request_exists", _n, _v,
    _PH + "NOT restored; dead-market gap CLOSED. ins_buf_cancel_and_rerequest_exists (PromiseInsBufDelayedExitFwd.lean:342, "
    "since 128902b) composes the cancel ExitStep with the re-request ExitStep on the committed chain and pins the final "
    "receipt (the earlier 'no theorem states the composition' reasons meant no LedgerTrace / GlobalSafe composition, which is "
    "still true, #229). Its RequestReady now (40245d6) covers closed / replaced markets with cap 0. Remaining narrowing: "
    "fixed cancelMetas / requestMetas (owner read-only signer, no trailing accounts; owner-as-writable-fee-payer txs "
    "outside) plus Funded / P.Signed premises, vs the old arbitrary-SvmState InsCancelHyps / InsReqPrep. Still WEAKER || "
    + _r[:500])

# ---------------- 40245d6..e4589eb (c1f3193: Core op 14 handleStartWindDown generated from one lean-svm
# Query.ByteUpdate `windDownAction`, validated by generic ByteUpdate.verify; e4589eb: insurance queue histories carry
# Safe (LedgerFunds + receipt Book + Percolator6ChainRel + GlobalSafe) from the start via `history`, cancel->request
# composed by `replace`; lean-svm 2bd33f1 -> 4965422 -> 0de4c33) ----------------
# Review: proof-ledger/REVIEW-e4589eb.md. Checker at c1f3193 and at e4589eb before: 21 same, 5 changed,
# 9 missing-unreviewed, 179 ok, 546 WEAKER (the same 14 rows at both).
_PH = "40245d6..e4589eb re-review (lean-svm 2bd33f1->0de4c33): "
_WD = ("statement text and section ctx identical at c1f3193/e4589eb; explain_tdeps (40245d6 -> c1f3193): the ONLY changed "
       "reachable definition is Core.SimpleOps.handleStartWindDown (now `unpack1 input aliasedAccounts; windDownAction.run "
       "getClockSlot <mkt, ix, pid>`). Upstream start_unpack (AbstractSimpleSpecs, simp only + rfl) equates it to the old "
       "StartWindDownAccs.unpack-shaped body: parseStrict1/109, writable/invalidAccountData, owner/illegalOwner, "
       "size==Market.size/invalidAccountData, magic/invalidMagic, status==ACTIVE/invalidStatus, getClockSlot, "
       "lastOracleSlot + maxStaleness u64 reads, age>limit/oracleNotStale, storeU8 status WINDDOWN: same order and codes. "
       "Core pin unchanged (113584 B, sha 29e04478..d25f); byte identity not reproduced by us. NOTE the indexer does not "
       "reach windDownAction (dotted token windDownAction.run unresolved), so the op-14 check list is guarded only by the "
       "ELF sha pin. Verdict kept || ")
_last = {r[0]: r for r in R}
for _row in ("TypedCertifiedCore.certified_core_chain_step_preserves_globalInv",
             "TypedCertifiedCore.certified_core_refines_dispatch_err",
             "TypedCertifiedCore.certified_core_refines_dispatch_ok",
             "TypedCertifiedCore.entry_ok_iff",
             "TypedEntrypointDispatch.entry_ok_iff",
             "TypedEntrypointDispatch.core_entrypoint_protocol",
             "TypedChainComposition.typed_of_exec",
             "TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws",
             "TypedWindDownTrace.op13_clearDeadLeg_constructive",
             "TypedWindDownAndLiveness.op16_resolveMarket_constructive",
             "TypedWindDownAndLiveness.op17_claimResolved_constructive",
             "TypedCloseAccountExists.op19_closeAccount_dispatch_exists",
             "TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PH + _WD + _r[:500])
_o, _n, _v, _r = _last[V + "TypedWindDownAndLiveness.op14_startWindDown_constructive"]
add("TypedWindDownAndLiveness.op14_startWindDown_constructive", _n, _v,
    _PH + "op14_startWindDown_constructive (RefineWindDown.lean:62) statement identical; proof now takes the forward run "
    "from windDown_verified (private; generic lean-svm Query.ByteUpdate.verify on windDownMetas = [mkt writable], sg = []) "
    "and the committed market readback from startWindDown_checked. validate_windDown / eligible / ready retired for "
    "allowed + ByteUpdate.enabled (same conditions; size now compared as UInt64.ofNat size = Market.size). The CLI's "
    "startWindDown tx is exactly [w(market)], so no shape gap for op 14. " + _WD + _r[:500])
_QH = ("e4589eb: cancel_safe / request_safe now take Safe w pid pool keys .. c (LedgerFunds + Book = lean-svm "
       "ReceiptPoolTrace.Index.Valid over the COMPLETE receipt set of the pool (member <-> belongs pid pool), supply >= "
       "balances + DEAD shares, pending <= shares + Percolator6ChainRel (DexMatch, w.Inv, slot) + GlobalSafe) and return "
       "Safe y; request cover is now derived from the Book (no cover premise). `history` (Promise6ProgCompiledRefinement) "
       "derives Safe at every prefix of a TraceLedger of enabled cancel/request Actions on ONE pool from Safe at start "
       "(startSafe still assumed, not from genesis), plus CompiledPercolator6Trace and LedgerTrace (queue steps logged "
       "Core-.idle). `replace` composes cancel -> re-request in one history with Safe and the final receipt pinned. "
       "SINGLE SLOT: executeChainTxn preserves c.slot (lean-svm executeChainTxn_slot_eq) and Safe.linked fixes s.slot = c.slot with s fixed across history, so no request -> wait -> withdraw. Histories contain ONLY queue ops: no deposit / withdraw / close / payout, no Core / vault / buffer steps, no pool "
       "NAV, no LpHolding, fixed cancelMetas / requestMetas (#233). Still WEAKER || ")
for _o, _n, _v, _r in [r for r in _last.values()
                       if r[2] == "WEAKER" and "483c8ae..d1a497b re-review" in r[3]
                       and not r[0].endswith("ins_cancel_request_exists")]:
    add(_o, _n, _v, _PH + _QH + _r[:600])
_o, _n, _v, _r = _last[V + "TypedCancelRequeue.ins_cancel_request_exists"]
add("TypedCancelRequeue.ins_cancel_request_exists", _n, _v,
    _PH + "e4589eb `replace` now composes cancel then re-request in ONE TraceLedger history carrying Safe (LedgerFunds, "
    "complete receipt Book, Percolator6ChainRel, GlobalSafe) from the start, and pins the final receipt to requested c .. "
    "{recOf c receipt with pending/unlock/requestSlot/exitCap := 0, startSlot := c.slot}; ins_buf_cancel_and_rerequest_exists "
    "now also exposes RequestReady and pending = 0 at the intermediate chain. So the LedgerTrace / GlobalSafe composition gap "
    "is CLOSED. NOT restored: fixed cancelMetas / requestMetas (owner read-only, no trailing accounts; owner-as-writable-"
    "fee-payer txs outside, #233) plus Funded / P.Signed premises, vs the old arbitrary-SvmState InsCancelHyps / InsReqPrep. "
    "Still WEAKER || " + _r[:500])

# ---------------- e4589eb..20b21d9 (#233: QueueShape -- insurance RequestWithdraw / CancelWithdraw theorems over any
# writable flags on the role accounts, any signer list and any DISTINCT trailing accounts; request_forward now public,
# request_dispatch new; proof-only, lean-svm pin 0de4c33 unchanged) ----------------
# Review: proof-ledger/REVIEW-20b21d9.md. Checker at 20b21d9 before: 21 same, 0 changed, 1 missing-unreviewed
# (ins_cancel_dispatch_exists: replacement ins_buf_cancel_exists changed), 192 ok, 546 WEAKER.
_PH = "e4589eb..20b21d9 re-review (#233, lean-svm 0de4c33 unchanged, no program file changed): "
_F = "PromiseInsBufDelayedExitFwd."
_IC = _F  # InsuranceContract.lean declares namespace PromiseInsBufDelayedExitFwd
_QS = ("QueueShape (InsuranceContract.lean:28) makes cancelMetas = <receipt, q.receipt> :: <owner, q.owner> :: q.extra and "
       "requestMetas = <pool, q.pool> :: <receipt, q.receipt> :: <owner, q.owner> :: <mkt, q.market> :: q.extra; sg is an "
       "independent list, so the owner may be a writable signer (fee payer, the CLI's shape) and any trailing accounts are "
       "allowed. LocalTxSetup still requires (metas.map key).Nodup over the WHOLE list: any key that reappears at a "
       "trailing index (incl. a trailing copy of a role account such as the owner / fee payer; serialized as a dup marker) "
       "is covered by neither request_*/cancel_* nor alias_* (QueueAlias = Aliased 2 / Aliased 4 over the role slots only); "
       "the 1fe22d9 SvmState statements covered it because parseStrict2/4 checks only the role slots. Residual vs 1fe22d9 (not introduced by 20b21d9); "
       "accepted (no user money effect; the CLI never repeats a key). ")
_last = {r[0]: r for r in R}
_o, _n, _v, _r = _last[V + "TypedInsCancelExists.ins_cancel_dispatch_exists"]
add("TypedInsCancelExists.ins_cancel_dispatch_exists",
    [_F + "ins_buf_cancel_exists", _F + "cancel_verified", _IC + "cancel_enabled"], "STRONGER",
    _PH + "ins_buf_cancel_exists now ranges over any q : QueueShape with (wr : q.receipt = true := by rfl); at q = {} it is "
    "the e4589eb statement verbatim, so equal-or-stronger than the previously reviewed pin. The old InsCancelHyps also "
    "required wRec (receipt writable) and a signer owner, so the only new premise matches. The fee-payer-writable shape "
    "(q.owner = true) is now covered, which was #233's Done-when for this row. Funded-free dispatch-level head: "
    "cancel_verified (S, tag).forward under cancel_enabled (now also listing metaIsWritable receipt). " + _QS
    + "Verdict kept || " + _r[:400])
_RQ = (_PH + "RESTORED. Head theorem (pre-state only, no Funded / P.Signed): request_forward (FWD:308, private until "
       "20b21d9) takes S : LocalTxSetup c (requestMetas pool receipt owner mkt q) sg ix pid, R : RequestReady, owner IN sg, "
       "pending = 0, q.receipt = true and gives TxExecution (dirtyData [receipt slot]) (InsuranceModule.dispatch) sPre with "
       "InsReceipt.read t receipt = requested c pool mkt ix (recOf c receipt). Against 1fe22d9 ReqHyps/ReqPost: dispatch ok "
       "(TxExecution = run .ok + MemStackOr frame); pending = ixReq, requestSlot = slot, unlock = slot + delay, exitCap = "
       "floor(req*requestCash/tot) with requestCash = 0 unless matching (= old reqLive: owner = pool core, size >= Market, "
       "magic, marketId) i.e. old reqCap incl. the reqLive=false cap-0 branch; shares and pool totalShares unchanged (only "
       "the receipt slot is dirty, requested keeps shares). Premises map 1:1 (ixLen>=9 / len, wRec / q.receipt, signer / "
       "owner IN sg, ownPool/lenPool>=/magPool, ownRec/lenRec==/magRec, poolKey/bound, ownKey/mine, reqPos, delayPos, mktKey "
       "/ market, totPos, reqLe, pend0 / idle, fitNav / navFit, fitCap / capFit, fitUnlock / slotFit); room/align/layRec/"
       "layTot/disjTot are discharged by the serialized entry. Any writable flags on all four roles and any signer list: "
       "the old 'any flags' generality is back. Old row was success-only under a successful parseStrict4, so no error code "
       "or alias outcome is lost (alias_* still cover role-key repeats). The ExitStep form ins_buf_request_withdraw_exists "
       "additionally needs Funded over every writable meta incl. q.extra; not the head. " + _QS)
add("TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists",
    [_F + "request_forward", _F + "request_verified", _IC + "request_enabled", _IC + "price", _IC + "stale_cap"],
    "STRONGER", _RQ + "Was WEAKER (fixed requestMetas) since 40245d6")
add("TypedInsRequestCloseExists.handleRequestWithdrawK_exists",
    [_F + "request_dispatch", _F + "request_forward", _IC + "request_enabled", _IC + "price"], "SUBSUMED-HELPER",
    _RQ + "Handler row: request_dispatch (FWD:255) gives InsuranceModule.dispatch = handleRequestWithdrawK "
    "(poolOf c pool).kind at every sp, so request_forward is the handler run. The old row ranged over an arbitrary kind "
    "(ReqHyps does not tie kind to the pool byte); the only call site is handleRequestWithdraw = handleRequestWithdrawK "
    "(<- peekPoolKind input) (InsuranceModule.lean:870), so a kind other than the pool's byte is not reachable by any "
    "transaction: handler-level generality subsumed by the dispatch theorem. Was WEAKER since 40245d6")
_o, _n, _v, _r = _last[V + "TypedCancelRequeue.ins_cancel_request_exists"]
add("TypedCancelRequeue.ins_cancel_request_exists",
    [_F + "ins_buf_cancel_and_rerequest_exists", _F + "cancel_verified", _IC + "cancel_enabled", _F + "request_forward"],
    "STRONGER",
    _PH + "RESTORED. Old (1fe22d9): cancel dispatch at s0 under InsCancelHyps (any flags / trailing), an ASSUMED hSync to an "
    "arbitrary s2 (receipt bytes + keys equal, slot may be later; pool/mkt arbitrary), then InsReqPrep re-request at s2 "
    "(pend0 transported) -> both dispatches ok with InsCancelPost / ReqPost. New: (a) same-chain immediate composition "
    "ins_buf_cancel_and_rerequest_exists (FWD:364) now with INDEPENDENT shapes flags (cancel) and q (request), any signer "
    "list, any distinct trailing accounts; it DERIVES the transport (S2' on the committed chain, RequestReady + pending = 0 "
    "there) instead of assuming hSync, and pins the final receipt; its Funded / P.Signed premises are the price of the "
    "derived commit, not a narrowing of the assumed-sync old statement. (b) later-slot / intervening-state case: Funded-free "
    "cancel_verified + cancel_enabled at s0 and request_forward at ANY chain whose receipt has pending = 0 (what hSync "
    "gave the old theorem) - same trivial glue the old proof used. The default-shape replace / history (P6R, Safe) is NOT "
    "relied on. " + _QS + "Was WEAKER || " + _r[:300])
for _o, _n, _v, _r in [r for r in _last.values()
                       if r[2] == "WEAKER" and "40245d6..e4589eb re-review" in r[3] and "e4589eb: cancel_safe" in r[3]]:
    add(_o, _n, _v, _PH + "the queue-history layer stays at the DEFAULT shape: Action.cancel / Action.request, cancel_safe, "
        "request_safe, replace, insurance_{request,cancel}_refines (P6R:901/929/1018/1062/1091/1140) still elaborate at "
        "q := {} (owner read-only, no trailing accounts); only cancel_step / request_step took q. So the '(#233)' item in "
        "the reason below now belongs to #229 (histories), not #233. Still WEAKER for the reasons below || " + _r[:900])

# ---------------- 20b21d9..dae6a4c (6891075: nested Core debit certificates derived from the actual CPI slots, proof-only;
# dae6a4c: #234 guard -- Withdraw / RequestWithdraw test owner + data_len of the market BEFORE any market data load;
# queue dispatch theorems over StrictInput.Prefix 2/4 (any trailing aliases); queue histories over any QueueShape;
# insurance ELF 27976 -> 27944 B; lean-svm 0de4c33 -> 980cd3c -> 5a1e7ed) ----------------
# Review: proof-ledger/REVIEW-dae6a4c.md. Checker at dae6a4c before: 21 same, 11 changed, 15 missing-unreviewed,
# 170 ok, 543 WEAKER (26 insurance / queue rows, all via handleWithdrawK / quote / pin / Prefix moves).
_PH = "20b21d9..dae6a4c re-review (#234 market-read guard; lean-svm 0de4c33->5a1e7ed; insurance ELF 27944 B sha 2e5dab47..c40b): "
_MC = ("handleWithdrawK (InsuranceModule.lean:719) now takes ins from marketCash (:643): owner == percProg && dataLen >= "
       "Market.size is evaluated first and the magic / marketId / cash loads run only inside that branch. The old body "
       "(20b21d9 and the r16-deployed 85709e4) hoisted every (<- ...) of the && chain, so on mainnet (SIMD-0460 + "
       "account_data_direct_mapping) a reaped or short market faults instead of paying 0 (by source; error name "
       "AccountDataTooSmall per #234; not reproduced by us on the r16 ELF). "
       "marketCash_run (AbstractInsuranceSpecs.lean:15) gives the same value as the old condition; lean-svm loads never "
       "fail in the model (World.lean:838 serializeTx_data_byte_padded unchanged), so old and new bodies are identical in "
       "the model: statement text and section ctx unchanged (indexer stmt_same / ctx_same; only reachable defs "
       "handleWithdrawK / marketCash / quote moved). Success-conditional (backward) rows were sound vs mainnet for the old "
       "binary too. Verdict kept || ")
_QT = ("quote (InsuranceModule.lean:796, RequestWithdraw) now branches on owner == pool.percolatorProg && size >= "
       "Market.size BEFORE the tag / marketId reads (nested Query.branch, a real conditional: lean-svm Query.lean:92); "
       "same value (price only re-associates the && via `merge`). The old quote and the r16 handleRequestWithdrawK read "
       "magic / marketId unconditionally, so a request on a reaped / short market faulted on mainnet. ")
_IDX = ("the only reachable-def change is the insurance handleWithdrawK / marketCash (indexer over-approximation through "
        "shared insurance Kit lemmas); this row's program, ELF pin and statement text are unchanged. Verdict kept || ")
_last = {r[0]: r for r in R}
for _row in ("TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace",
             "TypedInsuranceSpecs.compiled_buffer_pool_withdraw_cpi_op25",
             "TypedInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep",
             "TypedInsuranceSpecs.compiled_withdraw_consumes_pending",
             "TypedInsuranceSpecs.compiled_withdraw_exact_payout",
             "TypedInsuranceSpecs.compiled_withdraw_timer_gate",
             "TypedInsuranceSpecs.withdraw_exact_payout_nonzero",
             "TypedInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId",
             "TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PH + _MC + _r[:400])
for _row in ("TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer",
             "TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer",
             "TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay",
             "TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId",
             "TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PH + _QT + "Backward rows (conditional on run = .ok): statement text unchanged, proofs adapt "
        "(`all_goals` over the extra branch). Verdict kept || " + _r[:400])
for _row in ("TypedInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot",
             "TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot",
             "TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws",
             "TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws",
             "TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws",
             "TypedModuleMathAndIns.mktInsStepLaw_of_repayRecord"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PH + _IDX + _r[:400])
_o, _n, _v, _r = _last[V + "TypedWindDownAndLiveness.op14_startWindDown_constructive"]
add("TypedWindDownAndLiveness.op14_startWindDown_constructive", _n, _v,
    _PH + "op14_startWindDown_constructive (RefineWindDown.lean:65) statement identical; only the section ctx moved "
    "(new local notation marketInput). Its helper windDown_verified is now public and covers ANY metas / signer list with "
    "0 < metas.length (was [mkt writable], sg = []): stronger helper. Core pin unchanged. Verdict kept || " + _r[:400])
_o, _n, _v, _r = _last[V + "TypedCertifiedInsuranceModule.entry_ok_iff"]
add("TypedCertifiedInsuranceModule.entry_ok_iff", _n, _v,
    _PH + "certified_insuranceModule_withdraw_sound statement identical; ELF re-pinned 27976 B / 2bfb6190.. -> 27944 B / "
    "2e5dab47..c40b (the #234 guard). NB the r16 mainnet insurance binary is 85709e4's 28056 B / 6602dad3.., not "
    "certified at this rev. " + _MC + _r[:300])
_PX = ("dae6a4c / lean-svm 5a1e7ed: request_forward, request_verified, request_dispatch, price, request_enabled take "
       "S : StrictInput.Prefix 4 and cancel_verified / cancel_refines / cancel_checked take Prefix 2 (lean-svm "
       "StrictInput.lean: AgaveTxBounds + Nodup of the FIRST n keys only; Prefix.ofLocal derives it from any "
       "LocalTxSetup), so the 20b21d9 residual (a key reappearing at a trailing index, incl. a trailing copy of the owner "
       "/ fee payer) is CLOSED at the dispatch level. request_forward's wr is now metaIsWritable RM receipt (any occurrence "
       "writable; implied by q.receipt = true), a weaker premise. The ExitStep forms (ins_buf_cancel_exists, "
       "ins_buf_request_withdraw_exists, ins_buf_cancel_and_rerequest_exists) still take LocalTxSetup (all keys distinct) "
       "+ Funded. ")
_SIMD = ("SIMD-0460: RequestReady does not require a live market (stale_cap: exitCap = 0 on a closed / short / "
       "mismatched market); on a reaped or short market the r16 / 20b21d9 binaries fault on mainnet (by source, not "
       "reproduced by us), so that success "
       "claim (and the 1fe22d9 ReqHyps reqLive = false case) was unsound vs mainnet, not a lost guarantee; the dae6a4c "
       "binary honours it (upstream test 75 on mainnet_svm; not reproduced by us; the model still reads 0 past data_len). ")
for _row in ("TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists",
             "TypedInsRequestCloseExists.handleRequestWithdrawK_exists",
             "TypedInsCancelExists.ins_cancel_dispatch_exists",
             "TypedCancelRequeue.ins_cancel_request_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PH + _PX + ("" if _row.endswith("ins_cancel_dispatch_exists") else _SIMD)
        + "Verdict kept || " + _r[:700])
for _row in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PH + "6891075 residual refresh: PromiseCoreDebitFwd.Payment no longer carries the 3 assumed "
        "CallerSlotCert fields (source/mint/dest) and dispatch_paid no longer assumes cpiBaselineMem / cpiBaselineSlots: "
        "both come from lean-svm CalleeEntry.of_marshal (980cd3c CalleeEntry.lean:21; from the marshal + resolveCpiInfos + "
        "key Nodup, which invoke already has). Payment is now TransferInputsGeneral + vault PDA derived / curve; Checks "
        "(23 fields) and the per-CPI-wire-state DebitInputs.accounts obligation are unchanged, so still MID. Also: dae6a4c "
        "marketCash guard (payout > 0 only on a live, full-size market; unchanged value). Still WEAKER || " + _r[:900])
for _o, _n, _v, _r in [r for r in _last.values()
                       if r[2] == "WEAKER" and "e4589eb..20b21d9 re-review" in r[3] and "e4589eb: cancel_safe" in r[3]]:
    add(_o, _n, _v, _PH + "#229 shape part CLOSED for distinct keys: Action.cancel / Action.request, cancel_safe, "
        "request_safe, replace and insurance_{request,cancel}_refines (P6R:903/935/1034/1081/1110/1160) now take any "
        "flags : QueueShape (writable flags, signer list, trailing accounts) with wr : flags.receipt = true and Extras "
        "(P6R:972: every other writable account has nonzero lamports; vacuous at the default shape). They still take "
        "LocalTxSetup (all keys distinct): trailing aliases are covered only by the dispatch theorems (Prefix 2/4). "
        "Remaining #229 items unchanged: queue-only Actions (no deposit / withdraw / close / payout / Core / vault "
        "steps), single slot, Safe assumed at start. Still WEAKER || " + _r[:900])

# ---------------- dae6a4c..accb07b (lean-svm 5a1e7ed -> 5b2e20c: Query.Fits bounded by data_len, Query.bounded /
# Update.Bounded obligations, serializeTx_data_byte_padded deleted; accb07b: request_bounded, PromiseWindDown.bounded,
# unguardedMarketNav witness, withdrawRoute / withdraw_forwarded refactor; no program or ELF change) ----------------
# Review: proof-ledger/REVIEW-accb07b.md. Checker at accb07b before: 21 same, 0 changed, 0 missing-unreviewed, 196 ok,
# 543 WEAKER (nothing moved). Reason-only refresh for the #235 rows; 0 restored, 0 weakened.
_PB = "dae6a4c..accb07b re-review (#235 partial; lean-svm 5b2e20c; no program / ELF change): "
_last = {r[0]: r for r in R}
for _row in ("TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists",
             "TypedInsRequestCloseExists.handleRequestWithdrawK_exists",
             "TypedCancelRequeue.ins_cancel_request_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PB + "request path is now read-bounded: lean-svm Query.Fits (Query.lean:25) is off + width <= "
        "data.size, Decodes (:68) promises loads only under Fits, Query.valid (:91) needs bounded x and "
        "Update.verifySlots (QueryUpdate.lean:122) needs Update.Bounded (:41, all inputs); accb07b request_bounded "
        "(InsuranceContract.lean:176) discharges it, and unguardedMarketNav_unbounded (:254) shows the pre-dae6a4c "
        "market probe cannot. The SVM memory model still gives total reads (World.lean:337-338 slotByte = 0 past data, "
        "rawLoadU64), so this is a proof-side bound, not a fault lemma. Statement unchanged; verdict kept || " + _r[:900])
for _row in ("TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace",
             "TypedInsuranceSpecs.compiled_buffer_pool_withdraw_cpi_op25",
             "TypedInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep",
             "TypedInsuranceSpecs.compiled_withdraw_consumes_pending",
             "TypedInsuranceSpecs.compiled_withdraw_exact_payout",
             "TypedInsuranceSpecs.compiled_withdraw_timer_gate",
             "TypedInsuranceSpecs.withdraw_exact_payout_nonzero",
             "TypedInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId",
             "TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PB + "Withdraw is SolanaM, not Query: marketCash_run (AbstractInsuranceSpecs.lean:15) is still a "
        "total-load value equation over any SvmState, so the #235 bound does NOT reach Withdraw (an unguarded body "
        "would still verify). Statement unchanged; verdict kept || " + _r[:900])

# ---------------- accb07b..e0db2ac (#228/#232: CoreLedger pre-state bundle, CoreLedger.coreReady discharges
# DebitInputs; new linked_withdraw_of_ledger / delayed_settlement_of_ledger; old surface kept; lean-svm pin 5b2e20c
# unchanged; no program / ELF change) ----------------
# Review: proof-ledger/REVIEW-e0db2ac.md. Checker at e0db2ac before: 21 same, 0 changed, 0 missing-unreviewed, 196 ok,
# 543 WEAKER. Premises of the single-step theorem are now PRE/CFG only, but every old 1fe22d9 conclusion also carried the
# vault SPL debit (burns derivable, not packaged), and covered delay = 0 pools and zero-pay burns: NOT restored.
# The 10 rows get the new theorems pinned as their nearest replacements (they were unpinned), verdict kept WEAKER.
_PI = "accb07b..e0db2ac re-review (#228; lean-svm 5b2e20c unchanged; no program / ELF change): "
_last = {r[0]: r for r in R}
_IBW = "PromiseInsBufWithdrawFwd."
for _row in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"):
    _o, _n, _v, _r = _last[V + _row]
    _lvl = (" Also ELF: old concluded CertifiedMachineOutcome on the pinned insurance ELF; the new theorem is source-level "
            "InsuranceModule.dispatch and no CheckedArtifact lift is applied to it." if "Certified" in _row else
            " Also: old concluded entrypoint = (0, t); new concludes dispatch = .ok (entry_ok_iff bridge not composed)."
            if "EntrypointDispatch" in _row else "")
    add(_row, [_IBW + "linked_withdraw_of_ledger", _IBW + "delayed_settlement_of_ledger"], "WEAKER",
        _PI + "PREMISE half DONE for the single step: linked_withdraw_of_ledger (IBW:1217) takes only Ready/tag/nd on the "
        "serialized entry state and LedgerPayment (IBW:1122) = LedgerFunds c, CallKeys b, CoreLedger (IBW:837, 23 fields on "
        "the pre-tx Chain accounts, assumed, no producer; mirrors the 1fe22d9 CorePoolCpiPremises bundle field for field) "
        "and Registered (CFG). DebitInputs, PoolSigner, the 23 Checks fields, vault PDA, marshal bounds are DERIVED "
        "(CoreLedger.poolSigner :871, CoreLedger.coreReady :1031 via debit_of_forwarded :912). NOT restored because the "
        "conclusion/scope is narrower than the 1fe22d9 statement (all three predate e0db2ac; new asks, not in #228): (1) "
        "LedgerPayment concludes only dispatch ok + committed MarketEffect debit + classic dest credit; the old vault "
        "splBalance - payout conjunct is absent, and pool totalShares - burn / receipt shares - burn are not stated "
        "(derivable from AbstractInsuranceSpecs withdrawalKRun :641 via compiled_withdraw_consumes_pending :885 on the "
        "dispatch post state, not packaged); (2) Entry.queued (IBW:139) requires withdrawDelaySlots > 0, old covered delay = 0 pools "
        "(InitPool default 0, IM:426); (3) Ready.payable (IBW:154) requires pay > 0, old covered the zero-pay burn "
        "(incl. the #234 reaped-market case). Delayed path (delayed_settlement_of_ledger :1319): LedgerFunds/CallKeys/"
        "CoreLedger/Entry/quote on the post-wait chain `next`, not derived from request-time c." + _lvl +
        " Source-level, not built by us. Still WEAKER || " + _r[:700])

# ---------------- e0db2ac..1f5b322 (#236: bilateralReduceCore requirePosRemEff now checks BOTH remainders' floor close
# cap only when BOTH legs keep raw (`rLegL' > 0 && rLegS' > 0`); a mode-1 reduce that flattens either leg no longer
# fails 103 on the other leg's 0-cap remainder. Core ELF re-pinned 113584 B, sha 29e04478..d25f -> 4011e5fd..06a4;
# remCap -> remCap_step + remCapBoth; LiteSVM test 97; lean-svm 5b2e20c unchanged) ----------------
# Review: proof-ledger/REVIEW-1f5b322.md. Checker at 1f5b322 before: 20 same, 6 changed, 19 missing-unreviewed, 182 ok,
# 533 WEAKER. All 25 moved rows: statement text and section ctx identical (indexer stmt_same / ctx_same, e0db2ac ->
# 1f5b322); explain_tdeps: the ONLY changed reachable defs are Core.Kernels.bilateralReduceCore (+ expectedSha256Hex for
# the three TypedCertifiedCore ELF rows). 0 restored, 0 weakened.
_PJ = "e0db2ac..1f5b322 re-review (#236; lean-svm 5b2e20c unchanged): "
_BR = ("statement text and section ctx identical; explain_tdeps (e0db2ac -> 1f5b322): the ONLY changed reachable def is "
       "Core.Kernels.bilateralReduceCore (Kernels.lean:921-926; the `&&` is at :924): `if rLegL' > 0 then require cap(L) > 0; if rLegS' > 0 then "
       "require cap(S) > 0` became `if rLegL' > 0 && rLegS' > 0 then require cap(L) > 0; require cap(S) > 0`. It only "
       "removes a failure (103) when one leg is flattened; no write, order or other code changes, so every success "
       "post-state of the old body is unchanged and OI <= raw (the unchanged :918 require), raw sums and activeLegs "
       "(debitLegRaw) are as before. Single caller: tradeCore mode 1 (:1047; mode 4 / Op 23 reach it via tradeCore). ")
_EL = ("Core ELF re-pinned: 113584 B (size unchanged), sha 29e04478..d25f -> 4011e5fd..06a4 (TypedCertifiedCore:21, "
       "TypedCertifiedIndex:82); not built by us. r16 Core is 113664 B / a79323f1.. (85709e4) and keeps the old check. ")
_last = {r[0]: r for r in R}
for _row in ("TypedCertifiedCore.certified_core_chain_step_preserves_globalInv",
             "TypedCertifiedCore.certified_core_refines_dispatch_err",
             "TypedCertifiedCore.certified_core_refines_dispatch_ok"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PJ + _BR + _EL + "Verdict kept || " + _r[:500])
for _row in ("TypedCertifiedCore.entry_ok_iff",
             "TypedEntrypointDispatch.entry_ok_iff",
             "TypedEntrypointDispatch.core_entrypoint_protocol",
             "TypedChainComposition.typed_of_exec",
             "TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws",
             "TypedWindDownTrace.op13_clearDeadLeg_constructive",
             "TypedWindDownAndLiveness.op14_startWindDown_constructive",
             "TypedWindDownAndLiveness.op16_resolveMarket_constructive",
             "TypedWindDownAndLiveness.op17_claimResolved_constructive",
             "TypedCloseAccountExists.op19_closeAccount_dispatch_exists",
             "TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PJ + _BR + "This row is not about Trade mode 1 (reached only through Core.dispatch). Verdict kept || "
        + _r[:500])
for _row in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PJ + "replacements linked_withdraw_of_ledger / delayed_settlement_of_ledger: " + _BR
        + "(reached through the nested Core dispatch). Residual of REVIEW-e0db2ac unchanged. Still WEAKER || " + _r[:900])
add("TypedTradeAndLiqSpecs.tradeCore_openImChecks", ["AbstractTradeAndLiqSpecs.tradeCore_openImChecks"], "EQUIVALENT",
    _PJ + "was SAME (moved to AbstractTradeAndLiqSpecs, identical text). " + _BR + "The theorem assumes mode byte = 0 "
    "(open), which never reaches bilateralReduceCore, so its meaning is unchanged.")

# ---------------- ef1d4c6..362edcb (#232 P4 Half 1 clause 3: InsuranceModule Op 3 CloseReceipt migrated onto
# lean-svm Query.Close (closeQuery / closeWrites / closeAction, InsuranceModule.lean:757-796); new close_bounded /
# close_layout / close_reaped / close_ledger / close_enabled (InsuranceContract.lean:269-356) and close_verified /
# close_refines / close_step_reaped / close_step_ledger / close_checked (PromiseInsBufDelayedExitFwd.lean:409-497);
# insurance ELF re-pinned 27944 B / 2e5dab47..c40b -> 28192 B / 3a192ca5..4646; lean-svm pin 955345a unchanged) -------
# Review: proof-ledger/REVIEW-362edcb.md. Checker at 362edcb before: 20 same, 0 changed, 15 missing-unreviewed, 192 ok,
# 533 WEAKER. All 15 moved rows are review-stale only: their pinned replacements have identical statement text and
# section ctx (ef1d4c6 -> 362edcb); explain_tdeps lists only handleCloseReceipt (body), ClosePos (new), EVT_INS_CLOSE /
# MAGIC_CLOSED (dropped from the INDEXED closure because the indexer does not follow the dotted `closeAction.run`; tool
# gap, predates: `cancelAction.runEntry` is not followed either) and, for the ELF row, expectedElfSize /
# expectedSha256Hex. None of the 15 rows is about Op 3. Plus 4 CloseReceipt rows restored (WEAKER since ca1d7ab).
_PK = "ef1d4c6..362edcb re-review (#232 Op 3 -> Query.Close; lean-svm 955345a unchanged): "
_C3 = ("statement text and section ctx identical; explain_tdeps (ef1d4c6 -> 362edcb): only handleCloseReceipt's body "
       "changed (reached through InsuranceModule.dispatch; ClosePos new; EVT_INS_CLOSE / MAGIC_CLOSED leave the indexed "
       "closure because the indexer does not follow `closeAction.run`). This row is not about Op 3. Our ELF diff "
       "(old 2e5dab47.. vs new 3a192ca5.., llvm-objdump, branch/call offsets normalised): the only code change is the "
       "Op 3 handler (+ the zeroWords helper moved), same check order and error codes, same tombstone bytes / lamport "
       "drain / event; every other op identical up to offsets. ")
_last = {r[0]: r for r in R}
for _row in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists",
             "TypedInsRequestCloseExists.handleRequestWithdrawK_exists",
             "TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists",
             "TypedInsCancelExists.ins_cancel_dispatch_exists",
             "TypedCancelRequeue.ins_cancel_request_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PK + _C3 + "Verdict kept || " + _r[:900])
_o, _n, _v, _r = _last[V + "TypedCertifiedInsuranceModule.entry_ok_iff"]
add("TypedCertifiedInsuranceModule.entry_ok_iff", _n, _v,
    _PK + "certified_insuranceModule_withdraw_sound " + _C3 + "ELF re-pinned 27944 B / 2e5dab47..c40b -> 28192 B / "
    "3a192ca5..4646 (TypedCertifiedInsuranceModule:13-14, TypedCertifiedIndex:69/84); hash matches a local build of "
    "362edcb (build-tree/bc2a0c6/src, clean), not built by this review. r16 mainnet insurance is still 85709e4's "
    "28056 B / 6602dad3.. Verdict kept || " + _r[:400])
_F = "PromiseInsBufDelayedExitFwd."
_IC = _F  # InsuranceContract.lean declares namespace PromiseInsBufDelayedExitFwd
_AIS = "AbstractInsuranceSpecs.compiled_closeReceipt_auth"
_CL = ("362edcb close path: close_refines (FWD:450; S : StrictInput.Prefix 2 c (cancelMetas receipt owner q) sg ix pid, "
       "tag : ix[0] = 3) gives the full Outcome of InsuranceModule.dispatch on the serialized Agave tx: success <-> "
       "closeContract.Enabled and executeChainTxn accounts = closeContract.commit (else unchanged). close_enabled "
       "(IC:320) is the iff: 1 <= ix.size, owner.lamports + receipt.lamports < 2^64, receipt != owner, both metas "
       "writable, owner IN sg, receipt owned by pid, data.size = 136, magic = INSR, rec.owner = owner, shares = 0. "
       "closeContract = .seq (.words receipt closeWrites) (.transfer receipt owner receipt.lamports), so commit gives "
       "owner.lamports' = owner + receipt (rule (c) rent reclaim; derivable from close_refines + Contract.apply / "
       "commit, no named lemma) and close_step_reaped (FWD:458) gives receipt = none. close_verified (FWD:424) "
       "gives the memory post (Query.Close.Written: closeWrites = 16 zero words + word 0 = 0x44454144, owner "
       "lamports sum, receipt 0) within the dirty footprint. Query.Close premises all discharged: Safe = close_layout, "
       "Bounded = close_bounded, time = a receipt-lamports read used as the clock (compute / fields ignore it; the unmodelled event logs it), route = "
       "dispatch_eq_of_opcode. Prefix 2 = AgaveTxBounds + first two keys distinct (trailing copies allowed); any "
       "writable flags (QueueShape) and signer list. close_checked (FWD:483) links to the pinned ELF under "
       "CheckedArtifact + CheckedCursorRuntimeObligations, the same shape as cancel_checked. ")
add("TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists",
    [_F + "close_refines", _IC + "close_enabled", _F + "close_step_reaped", _F + "close_verified"], "STRONGER",
    _PK + "RESTORED. " + _CL + "Against 1fe22d9 CloseHyps/ClosePost: dispatch ok under the guards -> same (iff now, "
    "plus the failure side); ClosePost magic=DEAD / data zero / receipt lamports 0 / owner = sum / frame -> "
    "close_verified Written + dirty, and close_refines commit (receipt reaped, owner credited exactly). Old premises "
    "map 1:1 (parsed / Prefix 2 + tag, wRec / wOwn / signer / ownRec / lenRec / magic / ownKey / shares0 / fitLam / "
    "close_enabled); old pend0 (pending = 0, NOT checked by the handler) is dropped, and layRec / fitZero / fitMag / "
    "fitOwnLam / fitRecLam / layOwnH / layRecH / disj* are discharged by the serialized entry. Was WEAKER since ca1d7ab")
add("TypedInsRequestCloseExists.handleCloseReceipt_exists",
    [_F + "close_verified", _F + "close_refines", _IC + "close_enabled"], "SUBSUMED-HELPER",
    _PK + "RESTORED as handler row (precedent: handleRequestWithdrawK_exists). close_verified routes dispatch to "
    "handleCloseReceipt (dispatch_eq_of_opcode) and validates it at every sp, so the handler run is the dispatch run. "
    + _CL + "Old pend0 premise dropped. Was WEAKER since ca1d7ab")
add("TypedWithdrawQueueNiAgave.insClose_requires_owner_signer",
    [_AIS, _F + "close_refines", _IC + "close_enabled"], "EQUIVALENT",
    _PK + "RESTORED (precedent: pvCancel_requires_owner_signer, 8e8e9c3). Handler level, any input: "
    "compiled_closeReceipt_auth (AbstractInsuranceSpecsModel.lean:164; statement unchanged since before ef1d4c6, "
    "proof redone in 362edcb) concludes from a successful handleCloseReceipt: parseStrict2 ok, owner slot signer flag "
    "set, receipt owned by the program, magic INSR, receipt.owner field = owner slot key, shares = 0. Tx level: "
    "close_refines + close_enabled give owner IN sg and rec.owner = owner on success. Residual: the old statement "
    "took only AgaveTxBounds (any metas); the tx-level form needs Prefix 2 (receipt != owner). An aliased pair is a "
    "dup marker, so parseStrict2 rejects it (109) and the old conclusion was vacuous there; the glue "
    "'serializeTx + parseStrict2 ok -> Prefix 2' is not stated. No user money effect. Was WEAKER since ca1d7ab")
add("TypedModuleMathAndIns.insModule_close_requires_empty_receipt", [_AIS, _IC + "close_enabled"], "STRONGER",
    _PK + "RESTORED (ledger catch-up; the replacement predates 362edcb, 362edcb only re-proves it). "
    "compiled_closeReceipt_auth concludes everything the old row did (parseStrict2 ok; signer flag readU8 != 0 = "
    "isSigner; receipt.owner field = owner key; shares = 0) plus receipt owned by program, magic INSR and the DEAD "
    "stamp (under 5 no-wrap/disjointness side conditions). close_enabled adds the tx-level iff. Was WEAKER since ca1d7ab")

# ---------------- 362edcb..5803a0d (#237: bilateralReduceCore auto-sweeps a 0-cap counterparty remainder when the
# other leg closes in full (Op 13 ACTIVE-path market accounting folded into the same mode-1 reduce); new require
# rMkt >= rLeg; Core ELF re-pinned 113584 B / 4011e5fd..06a4 -> 113920 B / 642e7ef2..ccdd; KF sweep lemmas +
# bilateralReduceCore_full_close_sweeps_zero_cap; LiteSVM t97 updated; lean-svm 955345a unchanged) ----------------
# Review: proof-ledger/REVIEW-5803a0d.md. Checker at 5803a0d before: 20 same, 6 changed, 19 missing-unreviewed, 186 ok,
# 529 WEAKER. The same 25 rows as at 1f5b322: statement text and section ctx identical for every row and every pinned
# replacement (362edcb -> 5803a0d); explain_tdeps: the ONLY changed reachable defs are Core.Kernels.bilateralReduceCore
# (+ expectedElfSize / expectedSha256Hex for the three TypedCertifiedCore ELF rows). 0 restored, 0 weakened.
_PL = "362edcb..5803a0d re-review (#237; lean-svm 955345a unchanged): "
_SW = ("statement text and section ctx identical; explain_tdeps (362edcb -> 5803a0d): the ONLY changed reachable def is "
       "Core.Kernels.bilateralReduceCore (Kernels.lean:904-960). UNLIKE 1f5b322 this changes success post-states: when "
       "one leg closes in full and the other keeps rem > 0 with legCloseCap(rem, oi', raw - red) = 0, the kept leg is "
       "debited its whole rawBasis (red' = rLeg), so it goes FLAT (activeLegs - 1, lockedMm released by syncLegMargins) "
       "and the side's raw drops by the extra rem with oi unchanged = Op 13 ACTIVE accounting on the post-reduce state "
       "(our port, all oi <= raw < 12: 4096 changed post-states, all cap-0 sweeps, all equal to old reduce + Op 13; "
       "same success set; the final oi' <= raw' require never fails). New conjunct rMkt >= rLeg (:916) fails 103 only "
       "off the raw-sum invariant. These rows keep their verdict because their statements are unchanged and quantify "
       "over Core.dispatch / the pinned ELF whatever bilateralReduceCore does; they re-check only if upstream's build "
       "is green (not compiled by us; footprint users bilateralReduceCore_foot / bilat_rule are tactic proofs that do "
       "not pin the debit amount). ")
_EL2 = ("Core ELF re-pinned: 113584 B / 4011e5fd..06a4 -> 113920 B / 642e7ef2..ccdd (TypedCertifiedCore:20-21, "
        "TypedCertifiedIndex); hash matches a local build of 5803a0d (build-tree/bc2a0c6/src, clean), not built by this "
        "review; objdump diff vs 4011e5fd: one contiguous changed region (+42 insns = +336 B), rest identical up to "
        "branch/call offsets. r16 Core is 113664 B / a79323f1.. (85709e4) and has neither #236 nor #237. ")
_last = {r[0]: r for r in R}
for _row in ("TypedCertifiedCore.certified_core_chain_step_preserves_globalInv",
             "TypedCertifiedCore.certified_core_refines_dispatch_err",
             "TypedCertifiedCore.certified_core_refines_dispatch_ok"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PL + _SW + _EL2 + "Verdict kept || " + _r[:500])
for _row in ("TypedCertifiedCore.entry_ok_iff",
             "TypedEntrypointDispatch.entry_ok_iff",
             "TypedEntrypointDispatch.core_entrypoint_protocol",
             "TypedChainComposition.typed_of_exec",
             "TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws",
             "TypedWindDownTrace.op13_clearDeadLeg_constructive",
             "TypedWindDownAndLiveness.op14_startWindDown_constructive",
             "TypedWindDownAndLiveness.op16_resolveMarket_constructive",
             "TypedWindDownAndLiveness.op17_claimResolved_constructive",
             "TypedCloseAccountExists.op19_closeAccount_dispatch_exists",
             "TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PL + _SW + "This row is not about Trade mode 1 (reached only through Core.dispatch). Verdict kept || "
        + _r[:500])
for _row in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _PL + "replacements linked_withdraw_of_ledger / delayed_settlement_of_ledger: " + _SW
        + "(reached through the nested Core dispatch). Residual of REVIEW-e0db2ac unchanged. Still WEAKER || " + _r[:900])
_o, _n, _v, _r = _last[V + "TypedTradeAndLiqSpecs.tradeCore_openImChecks"]
add("TypedTradeAndLiqSpecs.tradeCore_openImChecks", _n, _v,
    _PL + _SW + "The theorem assumes mode byte = 0 (open), which never reaches bilateralReduceCore, so its meaning is "
    "unchanged. Verdict kept || " + _r[:400])

# ---------------- 11dbdaf..677ca71 (#232 P4 Half 1: InsuranceModule Op 2 Withdraw migrated onto lean-svm
# Query.CpiUpdate2 (withdrawQuery / withdrawCompute / withdrawPoolWrites / withdrawReceiptWrites / withdrawAfter /
# withdrawAction, InsuranceModule.lean:653-996; handleWithdrawK keeps parseIxOnly + n >= 10 + 10 requireNonDup and
# hands off to (withdrawAction kind).run getClockSlot); new withdraw_bounded / withdraw_layout /
# unguardedWithdraw_reaped_not_bounded / unguardedWithdraw_not_bounded (InsuranceContract.lean:406-600) and
# withdraw_route / withdraw_reaped_zero / withdraw_zero_verified / withdraw_zero_refines / withdraw_zero_ledger
# (PromiseInsBufDelayedExitFwd.lean:586-702); insurance ELF re-pinned 28192 B / 3a192ca5..4646 -> 28808 B /
# 4064730e..aacb; lean-svm pin 955345a unchanged) ----------------
# Review: proof-ledger/REVIEW-677ca71.md. Checker at 11dbdaf: 20 same, 0 changed, 0 missing, 201 ok, 539 WEAKER (clean).
# Checker at 677ca71 before: 20 same, 11 changed, 28 missing-unreviewed, 172 ok, 529 WEAKER. All 39 moved rows are
# review-stale through handleWithdrawK (its body is now withdrawAction.run; exitCapLimit / commitExitQueue / marketCash
# leave the closure). Every row and every pinned replacement has identical statement text and section ctx
# (11dbdaf -> 677ca71) EXCEPT PromiseCompBackwardSafety.handleWithdrawK_minPayout_enforced (statement rewritten) and
# the linked_withdraw_of_ledger / delayed_settlement_of_ledger pair (statement text same, but Entry gained the field
# `distinct`). 0 restored, 0 weakened.
_W2 = "11dbdaf..677ca71 re-review (#232 Op 2 -> Query.CpiUpdate2; lean-svm 955345a unchanged): "
_WB = ("statement text and section ctx identical; explain_tdeps (11dbdaf -> 677ca71): handleWithdrawK's body is now "
       "parseIxOnly + n >= 10 + 10 requireNonDup + (withdrawAction kind).run getClockSlot (WithdrawRead / WithdrawPlan / "
       "withdraw* defs new; exitCapLimit / commitExitQueue / marketCash GONE). The row quantifies over a successful "
       "handleWithdrawK / dispatch run, and the success behaviour is unchanged (our ELF diff, llvm-objdump, offsets "
       "normalised, 3a192ca5.. vs 4064730e..: only the Op 2 handler and two removed noinline helpers differ; same check "
       "codes, same market guard (owner == percProg, then data_len >= 464, then magic / marketId), same min(live, cap) "
       "payout, same final pool / receipt bytes, same 7-account CPI and pool-PDA seeds, same event 53 args). Visible "
       "differences are error precedence only: ix.len < 9 is now tested after the 10 dup-marker checks (a short ix with "
       "a duplicate account returns 109 instead of 0x300000000), plus a new pool == receipt key compare (109) that is "
       "unreachable after the dup-marker check; the clock syscall is now unconditional (CU only). ")
_DIST = ("New premise: Entry (PromiseInsBufWithdrawFwd.lean:128) gains `distinct : readPubkey s (keyPtr (a 0)) != "
         "readPubkey s (keyPtr (a 1))` (pool key != receipt key; used for the new Query alias check). It flows through "
         "Ready into linked_withdraw_of_ledger / delayed_settlement_of_ledger and is assumed, not derived; it is "
         "derivable only in that serialized context (specs = b.specs: Entry.nd 0/1 + lean-svm "
         "CommitLift.txAccSpecs_nonDup_key_ne + AccountImage.of_input), not at the bare Entry level; upstream assumes it. "
         "True on every real serialized tx with slots 0/1 not dup-marked, so no user-flow money gap. The paying "
         "path is still the raw paying_withdraw_reaches_core proof (an unfold of CpiUpdate2.run), not "
         "CpiUpdate2.verify_cpi: after_ok / after_req are neither assumed nor discharged (verify_cpi has no instance). "
         "The #228 residual of REVIEW-e0db2ac (instant pools with payout > 0, conclusion gaps, ELF / entrypoint level, "
         "delayed path on next, CoreLedger assumed) is unchanged. New zero-payout forward results (withdraw_zero_refines "
         "under Prefix 10 + a payout = 0 premise, discharged by withdraw_reaped_zero for c.accts mkt = none) cover the "
         "#234 burn-on-reaped-market case but are not payment rows. Still WEAKER || ")
_last = {r[0]: r for r in R}
for _row in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _W2 + "replacements linked_withdraw_of_ledger / delayed_settlement_of_ledger: statement text and "
        "ctx identical; " + _WB + _DIST + _r[:700])
for _row in ("TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace",
             "TypedInsuranceSpecs.compiled_buffer_pool_withdraw_cpi_op25",
             "TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot",
             "TypedInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot",
             "TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws",
             "TypedInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep",
             "TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId",
             "TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer",
             "TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer",
             "TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay",
             "TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws",
             "TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws",
             "TypedInsuranceSpecs.compiled_withdraw_consumes_pending",
             "TypedInsuranceSpecs.compiled_withdraw_exact_payout",
             "TypedInsuranceSpecs.compiled_withdraw_timer_gate",
             "TypedInsRequestCloseExists.handleCloseReceipt_exists",
             "TypedInsRequestCloseExists.handleRequestWithdrawK_exists",
             "TypedWithdrawQueueNiAgave.insClose_requires_owner_signer",
             "TypedModuleMathAndIns.insModule_close_requires_empty_receipt",
             "TypedInsCancelExists.ins_cancel_dispatch_exists",
             "TypedCancelRequeue.ins_cancel_request_exists",
             "TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists",
             "TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists",
             "TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap",
             "TypedInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId",
             "TypedModuleMathAndIns.mktInsStepLaw_of_repayRecord",
             "TypedInsuranceSpecs.withdraw_exact_payout_nonzero"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _W2 + _WB + "(Rows not about Op 2 reach handleWithdrawK only through InsuranceModule.dispatch / "
        "CombinedInsStep; the close / request rows also see InsuranceModule.quote, whose only edit is the textual "
        "`Query.specialize` -> `specialize` under `open LeanSVM.Verify.Query`.) Verdict kept || " + _r[:700])
_o, _n, _v, _r = _last[V + "TypedCertifiedInsuranceModule.entry_ok_iff"]
add("TypedCertifiedInsuranceModule.entry_ok_iff", _n, _v,
    _W2 + "certified_insuranceModule_withdraw_sound " + _WB + "ELF re-pinned 28192 B / 3a192ca5..4646 -> 28808 B / "
    "4064730e7a9c570b5dd0b3a95879279d18ddf53893fdc15670c65e584ccbaacb (TypedCertifiedInsuranceModule:13-14, "
    "TypedCertifiedIndex); hash matches a local build of 677ca71 (build-tree/bc2a0c6/src, built by another session at "
    "06:39Z, not by this review). r16 mainnet insurance is still 85709e4's 28056 B / 6602dad3.. Verdict kept || "
    + _r[:400])
_o, _n, _v, _r = _last[V + "TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced"]
add("TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced", _n, _v,
    _W2 + "the replacement's STATEMENT was rewritten (PromiseCompBackwardSafety.lean:28). Still backward, any input, "
    "only premise `run : handleWithdrawK kind input s = .ok () t`. New conclusion: parse + cursor chain; one clock read "
    "getClockSlot s = .ok curSlot s1; the cooldown arithmetic (no-wrap, depSlot + cd <= curSlot); capLimit = u64::MAX "
    "when delay = 0, else pending > 0, burn <= pending, unlock <= curSlot and capLimit = floor(burn * exitCap / "
    "pending); live = floor(burn * cash / shares) with cash read at the ENTRY state s behind the owner + size guard; "
    "plan.payout = min live capLimit; plan.newTotSh = shares - burn; (ix.len = 17 -> minPayout else 0) <= payout; and "
    "the tail (CPI when payout > 0, then event 53 with the same payout) runs from mid = withdrawMidState s1 pool "
    "receipt plan to t. Old form: the same minPayout <= payout plus the old body text with three intermediate states "
    "a / b / d. The row's promise (the paid amount, hence the CPI amount and event, is >= minPayout when ix.len = 17) "
    "is kept, now with the cap / live formulas stated over the entry state. Dropped from the tail text: the four "
    "writable requires and the token-program check (now inside withdrawCompute, before the stores) and the explicit "
    "store sequence (now inside withdrawMidState); neither is the row's subject. Verdict kept || " + _r[:600])

# ---------------- 677ca71..032604b (#238: saturate InsuranceModule I + F in depositNav / navQuote / requestNav as
# Core Kernels.lean:677 does; new noinline depositMintShares prices a subsequent deposit on ceil((I+F)/2) and
# amount >>> 1 when I + F >= 2^64; RequestReady.navFit dropped; folds the REVIEW-677ca71 items: Entry.distinct
# removed (derived as Entry.pool_ne_rec from pool size >= 168 vs receipt size 136), handleWithdrawK_minPayout_enforced
# restates the full receipt plan + the payout > 0 CPI gates, unused fits_of_ge / fits_of_eq removed; insurance ELF
# re-pinned 28808 B / 4064730e..aacb -> 29352 B / d7bb33e1..bca4 = our autobuild of 032604b; lean-svm 955345a
# unchanged) ----------------
# Review: proof-ledger/REVIEW-032604b.md. Checker at 032604b before: 20 same, 11 changed, 22 missing-unreviewed,
# 178 ok, 529 WEAKER. All 33 moved rows are review-stale through handleDepositK / depositNav / navQuote /
# requestNav (+ satAdd64 / depositMintShares new), InsPoolStep, DepositPricing, RequestReady, navRec or Entry. Every
# pinned replacement has identical statement text and ctx EXCEPT handleWithdrawK_minPayout_enforced (insert-only).
# The three deposit rows stated as `type_of% (depositRun ..)` hide a real statement change (hand-diffed, below).
# 0 restored (navFit is cited in no row's reason), 0 weakened.
_W3 = "677ca71..032604b re-review (#238 saturated I + F; lean-svm 955345a unchanged): "
_PROG3 = ("Program delta (our llvm-objdump of the local 032604b build d7bb33e1.. vs 4064730e.., call offsets normalised): "
          "only requestNav (checked add + error return -> saturate at u64::MAX), the Op 4 caller (error path gone), "
          "depositNav (saturate), the new noinline depositMintShares (72 insns) and the Op 1 call site (+ stack-slot "
          "churn) differ; Op 2 / 3 / 5 bytes identical. ")
_ENTRY3 = ("Premise reductions on the replacements: Entry.distinct (pool key != receipt key, assumed since 677ca71) is "
           "gone from Entry and derived inside linked_withdraw(_of_ledger) / delayed_settlement(_of_ledger) as "
           "Entry.pool_ne_rec (TxSlotBundle + AccountImage.of_input: pool data >= 168 B vs receipt = 136 B, so the "
           "keys differ); paying_withdraw / paying_withdraw_reaches_core take it as an explicit hypothesis (bare "
           "Entry level, where it is not derivable). RequestReady.navFit (I + F < 2^64, unguaranteed, #238) is gone "
           "from delayed_settlement(_of_ledger); navRec now saturates, which equals the old value under the old "
           "premise. Statement text and ctx identical, so the rows' statements are equal with two fewer premises. "
           "The e0db2ac #228 residual (instant pools with payout > 0, conclusion gaps, ELF / entrypoint level, "
           "delayed path on next, CoreLedger assumed) and the 677ca71 caveat (paying path not on "
           "CpiUpdate2.verify_cpi) are unchanged. Still WEAKER || ")
_last = {r[0]: r for r in R}
for _row in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _W3 + "replacements linked_withdraw_of_ledger / delayed_settlement_of_ledger. " + _ENTRY3
        + _r.split("Still WEAKER || ", 1)[-1][:700])
_DEP3 = ("Deposit program change: depositNav saturates I + F at u64::MAX (front-cap check fronted <= "
         "floor(navSat * maxFrontBps / 10^4), at least as strict as before); a subsequent deposit (S > 0) mints via "
         "depositMintShares = floor(amt * S / (I + F)) when I + F < 2^64 (bit-identical to 677ca71) and "
         "floor((amt >>> 1) * S / ceil((I + F) / 2)) otherwise (proved <= floor(amt * S / (I + F)), so incumbents are "
         "never diluted; the depositor loses < 1 share + ~1 atom of value, kept by the pool). The first deposit (S = 0) "
         "still overflows (checkedAdd64 navSat amount), as before. Where the replacement is `type_of% (depositRun ..)` "
         "(compiled_deposit_pricing_and_cpi, compiled_insDeposit_refines_insPoolStep, depositSpec_of_run) the real "
         "statement changed although the wrapper text did not (the ledger tool does not fingerprint a type_of% "
         "target): the conclusion conjunct `ins + fronted < 2^64` is gone (it described the removed overflow "
         "rejection, now false by design), DepositPricing / DepPostBody / DepositPost (insDepositMint65Nat) state the "
         "exact piecewise mint over the TRUE Nat I + F plus `minted <= amt * S / (I + F)`; for I + F < 2^64 the "
         "content is identical. InsPoolStep.deposit is widened to any m <= floor(amt * S / (I + F)) (was =): "
         "every forall-trace theorem (no-dilution, share conservation) is at least as strong, and the exact mint "
         "stays in DepPostBody, so no depositor-side fact is lost (none was stated at trace level). ")
for _row in ("TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace",
             "TypedInsuranceSpecs.compiled_deposit_binds_marketId",
             "TypedInsuranceSpecs.compiled_deposit_minShares_and_latest_startSlot",
             "TypedInsuranceSpecs.compiled_deposit_pricing_and_cpi",
             "TypedInsuranceSpecs.compiled_insDeposit_refines_insPoolStep",
             "TypedInsuranceSpecs.depositSpec_of_run",
             "TypedInsuranceSpecs.insuranceModule_depositK_rejects_truncated_minShares",
             "TypedInsuranceSpecs.insuranceModule_deposit_enforces_ix_len"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _W3 + _DEP3 + _PROG3 + "Verdict kept || " + _r[:700])
_REQ3 = ("Request program change: navQuote / requestNav saturate I + F at u64::MAX (no ArithmeticOverflow on "
         "RequestWithdraw); exitCap = floor(req * min(I + F, 2^64 - 1) / S). RequestReady.navFit is dropped and "
         "navRec saturates (equal to the old I + F under the old premise), so request_enabled / price / "
         "request_forward / ins_buf_request_* / ins_buf_cancel_and_rerequest_exists are strictly stronger; "
         "nav_ok_overflow_saturates states the saturated quote. The backward replacements are not type_of% and "
         "are textually identical: compiled_requestWithdraw_locks_timer states `exists nav, nav <= I + F and exitCap = "
         "floor(req * nav / S)` (already an inequality at 677ca71; now discharged by min_le_left), and "
         "mismatched_marketId_zero_cap / live_binds_marketId / requires_delay do not mention nav. The close / cancel rows reach the changed defs "
         "(request and deposit) only through InsuranceModule.dispatch. Statement text and ctx "
         "identical. ")
for _row in ("TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId",
             "TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer",
             "TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer",
             "TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay",
             "TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap",
             "TypedInsRequestCloseExists.handleCloseReceipt_exists",
             "TypedInsRequestCloseExists.handleRequestWithdrawK_exists",
             "TypedWithdrawQueueNiAgave.insClose_requires_owner_signer",
             "TypedModuleMathAndIns.insModule_close_requires_empty_receipt",
             "TypedInsCancelExists.ins_cancel_dispatch_exists",
             "TypedCancelRequeue.ins_cancel_request_exists",
             "TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists",
             "TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _W3 + _REQ3 + _PROG3 + "Verdict kept || " + _r[:700])
_o, _n, _v, _r = _last[V + "TypedCertifiedInsuranceModule.entry_ok_iff"]
add("TypedCertifiedInsuranceModule.entry_ok_iff", _n, _v,
    _W3 + "certified_insuranceModule_withdraw_sound statement text and ctx identical; ELF re-pinned 28808 B / "
    "4064730e..aacb -> 29352 B / d7bb33e107f13d1e366bbfb612ba0a8fa9a19d328720810e5bd19122e98bcba4 "
    "(TypedCertifiedInsuranceModule:13-14, TypedCertifiedIndex); hash matches our autobuild of 032604b "
    "(build-tree/bc2a0c6/src, 07:30Z, --certify-strict, not built by this review). " + _PROG3
    + "r16 mainnet insurance is still 85709e4's 28056 B / 6602dad3.. Verdict kept || " + _r[:400])
_o, _n, _v, _r = _last[V + "TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced"]
add("TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced", _n, _v,
    _W3 + "the replacement's statement gained conjuncts only (insert-only diff, PromiseCompBackwardSafety.lean:28): "
    "plan.newRecSh = curSh - burn, plan.newMin, plan.newPending, plan.newReqSlot, plan.newUnlock, plan.newCap as "
    "entry-state formulas, and payout > 0 -> dex / mkt / destTok / vaultPda writable and tokProg in {SPL, Token-2022}. "
    "This restores what the 677ca71 restatement had dropped from the tail text. Strictly stronger; verdict kept || "
    + _r[:600])

# ---------------- 032604b..4255f5c (lean-svm 955345a -> 5196e53; CloseReceipt closeAction.run (lamports receipt)
# -> closeAction.runNoClock (slot := 0) with Close.event now taking the drained target lamports as a 4th arg;
# new handleWithdrawK_rejects_below_minPayout (CpiUpdate2.run_error corollary, our REVIEW-677ca71 2b ask) and
# withdraw_zero_checked (pinned-ELF transfer of the zero-payout path); insurance ELF pin unchanged d7bb33e1..bca4)
# Review: proof-ledger/REVIEW-4255f5c.md. Checker at 4255f5c before: 20 same, 0 changed, 19 missing-unreviewed,
# 192 ok, 529 WEAKER. All 19 are review-stale only through closeAction / handleCloseReceipt (explain_tdeps); every
# pinned replacement keeps statement text and ctx EXCEPT close_verified (Written slot arg receipt-lamports -> 0; slot
# is ignored by closeQuery / compute / closeWrites, so equal). 1 restored (minPayout rejection), 0 weakened.
_W4 = "032604b..4255f5c re-review (lean-svm 5196e53; CloseReceipt -> Query.Close.runNoClock): "
_CL4 = ("explain_tdeps: only closeAction (event := fun _ _ _ lam, the 4th Close.event arg = target lamports read inside "
        "Close.run) and handleCloseReceipt (closeAction.runNoClock; was closeAction.run (AccountView.lamports receipt), "
        "i.e. receipt lamports passed as a fake clock slot) changed. compute / fields ignore the slot, so the close model "
        "and Written are equal; event 54 still logs the receipt lamports (same value: both reads see the same pre-write "
        "state). Statement text and ctx identical (close_verified: Written slot arg receipt-lamports -> 0, equal). ")
_last = {r[0]: r for r in R}
for _row in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCertifiedInsuranceModule.entry_ok_iff",
             "TypedInsRequestCloseExists.handleCloseReceipt_exists",
             "TypedInsRequestCloseExists.handleRequestWithdrawK_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedWithdrawQueueNiAgave.insClose_requires_owner_signer",
             "TypedModuleMathAndIns.insModule_close_requires_empty_receipt",
             "TypedInsCancelExists.ins_cancel_dispatch_exists",
             "TypedCancelRequeue.ins_cancel_request_exists",
             "TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists",
             "TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"):
    _o, _n, _v, _r = _last[V + _row]
    add(_row, _n, _v, _W4 + _CL4 + "Verdict kept || " + _r.split(" || ", 1)[-1][:900])
add("TypedInsWithdrawMinPayout.handleWithdrawK_rejects_below_minPayout",
    ["PromiseInsBufDelayedExitFwd.handleWithdrawK_rejects_below_minPayout"], "EQUIVALENT",
    _W4 + "RESTORED (WEAKER since ca1d7ab). New theorem (PromiseInsBufDelayedExitFwd.lean:699): Prefix 10 + tag 2 + "
    "9 <= ix.size + withdrawQuery eval = ok v + withdrawComputeEval v c.slot = error minPayoutNotMet -> "
    "InsuranceModule.dispatch returns exactly IErr.minPayoutNotMet (515) and executeChainTxn leaves the chain unchanged. "
    "withdrawComputeEval throws 515 only from withdrawGatesEval's first check (payout < minPayout, minPayout = ix[9..17] "
    "when ix.len = 17 else 0) after the cooldown / cap / live checks pass, i.e. the old WithdrawPreconditions + "
    "`below` premise in Except form, for any pool kind and queue/cash mode. Conclusion: dispatch-level exact code (old: "
    "handler-level) and whole-chain rollback (old: SvmState account-memory + high-stack frame of the failing run, which "
    "the chain rollback subsumes for users). Scope is the serialized Prefix 10 tx (old: any SvmState), the context "
    "every real Withdraw runs in. Proof: CpiUpdate2.run_error + withdraw_bounded + withdraw_route, as asked in "
    "REVIEW-677ca71 2b.")

# ---------------- b07c020..0f6e98d (#228: CpiUpdate2.verify_cpi instantiated for positive-payout Op 2, new
# PromiseInsBufWithdrawCpi; proof-only, lean-svm 5196e53 unchanged) ----------------
# Review: proof-ledger/REVIEW-0f6e98d.md. The 10 insurance/buffer payment rows (WEAKER since e0db2ac) are RESTORED:
# every e0db2ac blocker (vault debit / burns not packaged, delay = 0 pools, zero pay, ELF / entrypoint level) is now
# covered by a public theorem with pre-state premises only. Compile-gated: revert this block if proofs-0f6e98d fails.
_PK = "b07c020..0f6e98d re-review (#228 verify_cpi for Op 2; lean-svm 5196e53 unchanged; no program / ELF change): "
_CPI = "PromiseInsBufWithdrawCpi."
_DEF = "PromiseInsBufDelayedExitFwd."
for _row in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists",
             "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
             "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end",
             "TypedCoreCpiDischarge.handleWithdrawK_end_to_end", "TypedCoreCpiDischarge.handleWithdraw_end_to_end",
             "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end", "TypedInsWithdrawPayment.handleWithdrawK_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists",
             "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"):
    _news = [_CPI + "withdraw_cpi_settled", _DEF + "withdraw_zero_refines"]
    _lvl = ""
    if "Certified" in _row or "EntrypointDispatch" in _row:
        _news += [_CPI + "withdraw_cpi_checked", _DEF + "withdraw_zero_checked"]
        _lvl = (" Level: withdraw_cpi_checked / withdraw_zero_checked give HandlerCertified Contract.CheckedResult on the "
                "pinned ELF (halts, never traps, deterministic, ret 0 iff Enabled, machineAccounts = commit), with the "
                "same kind of obs runtime-obligation premise the old certified rows took; with Enabled from "
                "withdraw_cpi_settled this is ELF success + effects (composition immediate, not stated). Old entrypoint "
                "rows concluded source entrypoint = (0, t); the ELF-level CheckedResult subsumes it for users.")
    add(_row, _news, "EQUIVALENT",
        _PK + "RESTORED (WEAKER since e0db2ac). Positive payout: withdraw_cpi_settled (Cpi:3342) premises Prefix 10 + tag 2 + "
        "local Enabled (= withdraw_enabled 25-conjunct pre-state iff, any delay incl. 0) + 0 < pay + LedgerFunds c + "
        "CoreLedger (pre-tx Chain, = 1fe22d9 CorePoolCpiPremises + tokProg) + Registered + core in linked + pid/core != "
        "SPL token id; concludes linked-runtime tx success, accts = withdrawFullContract commit, pool totalShares - burn, "
        "receipt shares - burn, mkt cash / dex bucket total / dex vaultBalance - pay, vault splAmount - pay, dest "
        "splAmount + pay, LedgerFunds c', foreign Protects. after_req/after_ok of verify_cpi DISCHARGED from pre-state "
        "(grants_and_body_enabled Cpi:330, withdraw_after_run Cpi:1066 + withdraw_cpi_writeback Cpi:2904 via "
        "linked_paid_exact + lean-svm CpiWriteback.of_splTokenTransferV1, classic SPL v1). Zero payout: withdraw_zero_refines "
        "(local commit = burns). Old: handler-level SvmState (5 rows with mid-run PayExtra X premise, end_to_end rows "
        "EndToEndPoolHyps), single step, classic SPL only (tokId), CorePoolCpiPremises assumed - same scope as new. "
        "Residual nits (not losses): pos/zero split across two theorems (case split via withdraw_eval_ok_iff, not stated); "
        "LedgerFunds c extra (whole-ledger fact true of every Agave chain); hCoreTok derivable from Registered.token. "
        "Gaps 5/6 (delayed path from request-time chain, CoreLedger from Inv) are new asks, old rows also single-step." + _lvl)

# ---------------- 0f6e98d..ae05eee (#120 dynamic hygiene queue, #239 legacy WithdrawFwd retired, #234 reaped
# burn+close; proof-only, lean-svm 5196e53 unchanged) ----------------
# Review: proof-ledger/REVIEW-ae05eee.md. Pure re-pin of the 10 rows restored at 0f6e98d: withdraw_cpi_settled /
# withdraw_cpi_checked have byte-identical statement + section context; explain_tdeps shows only three removed
# reachable-set entries (proRata, withdrawEntries, withdrawLayout; all three still exist) and no surviving def changed.
# Verdict unchanged. Compile-gated on proofs-ae05eee.
_PK2 = ("0f6e98d..ae05eee re-pin (statement + ctx identical; tdeps fp moved only by three removed reachable-set "
        "entries proRata / withdrawEntries / withdrawLayout, all still existing; no surviving def changed). ")
for _old, _news, _verdict, _reason in [r for r in R if r[3].startswith(_PK)]:
    add(_old, _news, _verdict, _PK2 + _reason)

# ---------------- ae05eee..caf9b3f (42fd853 WithdrawEnabled / Nat credit / hCoreTok cleanup; caf9b3f WithdrawBase,
# Core Op 9/25 Contract, InsExitStep/InsExitTrace lifecycle; proof-only, lean-svm 5196e53 unchanged) ----------------
# Review: proof-ledger/REVIEW-caf9b3f.md. Re-pin of the same 10 rows. withdraw_cpi_settled statement changed in 42fd853
# and is STRICTLY STRONGER (premise hCoreTok : core != splTokenProgId dropped; new conjunct dest splAmount.toNat =
# old.toNat + pay.toNat). withdraw_cpi_checked statement + ctx identical. Both tdeps fps moved only by `AccountDb`
# entering the checker's reachable set (TypedChainComposition.AccountDb := Chain, unchanged, newly import-reachable via
# the new PromiseCoreCompiledBridge import; Lean resolves the statement's AccountDb to HandlerContract.AccountDb).
# Verdict unchanged. Compile-gated on proofs-caf9b3f.
_PK3 = ("ae05eee..caf9b3f re-pin (withdraw_cpi_settled strictly stronger since 42fd853: hCoreTok premise dropped, "
        "Nat dest-credit conjunct added; withdraw_cpi_checked stmt+ctx identical; tdeps fp moved only by checker "
        "short-name resolution of AccountDb via new PromiseCoreCompiledBridge import). ")
for _old, _news, _verdict, _reason in [r for r in R if r[3].startswith(_PK2)]:
    add(_old, _news, _verdict, _PK3 + _reason)

# ---------------- caf9b3f..9b61529 (#239 item 1: lean-svm 5196e53 -> 5430cfc, CPI writeback lifted to
# HandlerCpiForwarded.CpiWriteback.of_forwarded{,_words2_spl}; proof-only, ELF unchanged) ----------------
# Review: proof-ledger/REVIEW-9b61529.md. Re-pin of the same 10 rows. withdraw_cpi_settled / withdraw_cpi_checked
# statement + ctx byte-identical. tdeps fp moved only by (a) coreWithdrawBody / splWithdrawScope deleted and
# withdrawFullContract now naming PromiseCoreDebitFwd.coreDebitContract / coreSplScope directly (bodies textually
# identical; the old rfl bridges), (b) checker short-name artifacts: AccountDb leaves and PromiseLinkedCoreCpi.nested
# (unchanged file) enters the reachable set. Verdict unchanged. Compile-gated on proofs-9b61529.
_PK4 = ("caf9b3f..9b61529 re-pin (stmt+ctx identical; withdrawFullContract inlines coreDebitContract/coreSplScope, "
        "textually identical to the removed coreWithdrawBody/splWithdrawScope; rest checker short-name artifacts). ")
for _old, _news, _verdict, _reason in [r for r in R if r[3].startswith(_PK3)]:
    add(_old, _news, _verdict, _PK4 + _reason)

# ---------------- 9b61529..38314b3 (#235 PROGRAM change: 6 data_len guards in 5 handlers before short-account reads --
# Core Op 19 CloseAccount (dlen == PflOff.size || Market.size), Vault Op 3 (vaultPfl == PflOff.size), Vault Op 4
# (vaultFeeTok >= 165, 505), Vault Op 9 (dex == DexOff.size, vaultPfl == PflOff.size), Reward Op 2 SubmitBid
# (targetEscrow >= 165, 413); ELFs re-pinned: Core 113920 -> 113992 (642e7ef2 -> 1b99d313), Vault 69040 -> 69264
# (860dec79 -> 348d43ad), Reward 38672 -> 38720 (48a83296 -> db6e906d); insurance d7bb33e1 unchanged; lean-svm 5430cfc
# unchanged) ----------------
# Review: proof-ledger/REVIEW-38314b3.md. Checker before: 19 same, 8 changed, 24 missing-unreviewed, 181 ok, 528 WEAKER.
# Every moved row (old or replacement): statement + section ctx identical 9b61529 -> 38314b3; explain_tdeps: the ONLY
# changed reachable defs are handleCloseAccount / handleWithdrawVault / handleVaultTakeoverLiquidate /
# handleSettleMaturedWithdrawVault / handleSubmitBid and the 3 ELF pins. Each guard only turns a read past data_len
# into a clean error: on every previously-succeeding input the account already had that size (later check of the same
# size, or a required SPL transfer into the account, or an immutable init-pinned size). Verdict unchanged.
# Compile-gated on proofs-38314b3.
_P235 = ("9b61529..38314b3 re-pin (#235 guards; stmt+ctx identical; only moved reachable defs = the 5 guarded handlers "
         "+ ELF pins; guards reject only accounts too short to have succeeded before). ")
_M235 = {V + n for n in (
    "AbstractSimpleSpecs.handleCloseAccount_spec", "PromiseCompBackwardSafety.handleWithdrawVault_payout_le_spot_equity",
    "PromiseCompBackwardSafety.pvWithdraw_requires_owner_signer", "PromiseCoreCranksFwd.op13_clearDeadLeg_constructive",
    "PromiseCoreCranksFwd.op17_claimResolved_constructive", "PromiseCoreMktInsLaw.core_op_mktStepLaws",
    "PromiseCoreWindDownCranksFwd.op14_startWindDown_constructive", "PromiseCoreWindDownCranksFwd.op19_closeAccount_constructive",
    "PromiseCoreWindDownOpsFwd.op16_resolveMarket_constructive", "PromiseInsBufWithdrawCpi.withdraw_cpi_checked",
    "PromiseInsBufWithdrawCpi.withdraw_cpi_settled", "PromiseVaultDelayedExitFwd.vault_cancel_withdraw_exists",
    "TypedCertifiedCore.certified_core_chain_step_preserves_globalInv", "TypedCertifiedCore.certified_core_refines_dispatch_err",
    "TypedCertifiedCore.certified_core_refines_dispatch_ok", "TypedCertifiedCore.entry_ok_iff",
    "TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_sound", "TypedCertifiedRewardModule.entry_ok_iff",
    "TypedChainComposition.typed_of_exec", "TypedRewardModuleSpecs.rewardModule_deposit_claim_conserved")}
for _old, _news, _verdict, _reason in list({r[0]: r for r in R}.values()):
    if _old in _M235 or any((n if n.startswith("Percolator") else V + n) in _M235 for n in _news):
        add(_old, _news, _verdict, _P235 + _reason)
add("TypedCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds",
    ["AbstractCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds"], "EQUIVALENT",
    _P235 + "was SAME (moved to AbstractCompanionSuite, statement identical to the 1fe22d9 baseline); only "
    "handleWithdrawVault moved (+1 data_len guard on vaultPfl, the same check pvDepositMktCount already makes later "
    "with the same error), proof skips 2 more steps (iterate 42 -> 44). Meaning unchanged.")

# ---------------- 38314b3..74c779d (#232 refactor: InsuranceModule withdrawCompute rebuilt as a Query.Scalar spec
# (withdrawComputeSpec; run inlined, eval = spec.eval, run_eq proof); dead program helpers exitCapLimit /
# commitExitQueue / marketCash (no program caller at 38314b3) and their Verify lemmas deleted (marketCash_run,
# Kit.exitCapOfRun, Kit.commitExitFrame, Kit.withdrawCooldown, local macro commitExitPost%); boring_99 asserts exact
# codes; insurance ELF pin d7bb33e1 unchanged; lean-svm 5430cfc unchanged) ----------------
# Review: proof-ledger/REVIEW-74c779d.md. Checker before: 19 same, 19 changed, 28 missing-unreviewed, 166 ok, 528 WEAKER.
# 44 moved decls (rows or replacement targets): 43 statement-identical (ctx moved only by the deleted commitExitPost%
# macro in AbstractInsuranceSpecs); explain_tdeps: the ONLY moved reachable defs are withdrawCompute{,Run,Eval,Spec}
# and the deleted withdrawCheckCd* / withdrawCap* / withdrawGates*. 1 statement change:
# handleWithdrawK_rejects_below_minPayout hMin `withdrawComputeEval v slot` -> `(withdrawCompute v slot).eval`; the old
# def was withdrawCompute's eval field, and Scalar.valid (run s = result s eval, result injective) fixes eval from run,
# which is the same check sequence -> same function, EQUIVALENT. Verdicts unchanged. Compile-gated on proofs-74c779d.
_P232 = ("38314b3..74c779d re-pin (#232 withdrawCompute -> Query.Scalar spec; dead exitCapLimit/commitExitQueue/marketCash "
         "removed; stmt identical except rejects_below_minPayout hMin over the same eval; Op 2 behaviour unchanged). ")
_M232 = {V + n for n in (
    'AbstractInsuranceSpecs.Kit.withdrawalRun',
    'AbstractInsuranceSpecs.combinedInsTrace_refines_insPoolTrace',
    'AbstractInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot',
    'AbstractInsuranceSpecs.compiled_deposit_binds_marketId',
    'AbstractInsuranceSpecs.compiled_deposit_pricing_and_cpi',
    'AbstractInsuranceSpecs.compiled_insDeposit_refines_insPoolStep',
    'AbstractInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId',
    'AbstractInsuranceSpecs.compiled_requestWithdraw_locks_timer',
    'AbstractInsuranceSpecs.compiled_requestWithdraw_requires_delay',
    'AbstractInsuranceSpecs.compiled_withdraw_consumes_pending',
    'AbstractInsuranceSpecs.compiled_withdraw_timer_gate',
    'AbstractInsuranceSpecs.depositSpec_of_run',
    'AbstractInsuranceSpecs.insuranceModule_depositK_rejects_truncated_minShares',
    'AbstractInsuranceSpecs.insuranceModule_deposit_enforces_ix_len',
    'AbstractInsuranceSpecs.insuranceModule_initPool_enforces_rent_floor_168',
    'AbstractInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap',
    'AbstractInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId',
    'AbstractInsuranceSpecs.moduleInsStep_refines_insPoolTrace',
    'AbstractInsuranceSpecs.withdraw_exact_payout_nonzero',
    'PromiseCompBackwardSafety.handleWithdrawK_minPayout_enforced',
    'PromiseCoreMktInsLaw.core_op_mktStepLaws',
    'PromiseCoreMktInsLaw.law_of_insRel',
    'PromiseCoreMktInsLaw.law_withdraw',
    'PromiseCoreMktInsLaw.market_post',
    'PromiseInsBufDelayedExitFwd.cancel_verified',
    'PromiseInsBufDelayedExitFwd.close_refines',
    'PromiseInsBufDelayedExitFwd.close_step_reaped',
    'PromiseInsBufDelayedExitFwd.close_verified',
    'PromiseInsBufDelayedExitFwd.handleWithdrawK_rejects_below_minPayout',
    'PromiseInsBufDelayedExitFwd.ins_buf_cancel_and_rerequest_exists',
    'PromiseInsBufDelayedExitFwd.ins_buf_cancel_exists',
    'PromiseInsBufDelayedExitFwd.request_dispatch',
    'PromiseInsBufDelayedExitFwd.request_forward',
    'PromiseInsBufDelayedExitFwd.request_verified',
    'PromiseInsBufDelayedExitFwd.withdraw_zero_checked',
    'PromiseInsBufDelayedExitFwd.withdraw_zero_refines',
    'PromiseInsBufWithdrawCpi.withdraw_cpi_checked',
    'PromiseInsBufWithdrawCpi.withdraw_cpi_settled',
    'PromiseInsuranceTxSpecs.tx_buffer_pool_withdraw_cpi_op25',
    'PromiseInsuranceTxSpecs.tx_insWithdraw_refines_insPoolStep',
    'PromiseInsuranceTxSpecs.tx_withdraw_consumes_pending',
    'PromiseInsuranceTxSpecs.tx_withdraw_exact_payout',
    'PromiseInsuranceTxSpecs.tx_withdraw_timer_gate',
    'TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_sound')}
for _old, _news, _verdict, _reason in list({r[0]: r for r in R}.values()):
    if _old in _M232 or any((n if n.startswith("Percolator") else V + n) in _M232 for n in _news):
        add(_old, _news, _verdict, _P232 + _reason)

# ---------------- 74c779d..e37bfd9 (#232/#203: PercolatorVault Op 5 RequestWithdrawVault / Op 6 CancelWithdrawVault
# rebuilt on lean-svm Query.Update2 (requestQuery/requestCompute/requestClock, cancelQuery/cancelCompute); new log64
# events 65/66; vault ELF re-pinned 69264 348d43ad -> 70640 3e79c6b2; legacy Entry/commitStep/fwd_* kit of
# PromiseVaultDelayedExitFwd replaced by Update2.verify + requestWithdrawVault_/cancelWithdrawVault_{bounded,safe};
# lean-svm 5430cfc unchanged) ----------------
# Review: proof-ledger/REVIEW-e37bfd9.md. Checker before: 19 same, 0 changed, 3 missing-unreviewed, 210 ok, 528 WEAKER.
# All 3 replacement targets are statement-identical 74c779d -> e37bfd9 (indexer: no theorem statement changed in the
# commit); fingerprints moved only through handleRequestWithdrawVault / handleCancelWithdrawVault and the vault ELF
# pin defs. Single-fault behaviour (codes, writes) unchanged; only multi-fault first-error order and the added
# events differ (see review). Verdicts unchanged. Compile-gated on proofs-e37bfd9.
_P232b = ("74c779d..e37bfd9 re-pin (#232 Vault Ops 5/6 -> Query.Update2, ELF 3e79c6b2; stmt identical; same "
          "single-fault codes/writes, multi-fault order + log64 65/66 added). ")
_M232b = {V + n for n in (
    'TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_sound',
    'PromiseCompBackwardSafety.pvCancel_requires_owner_signer',
    'PromiseVaultDelayedExitFwd.vault_cancel_withdraw_exists')}
for _old, _news, _verdict, _reason in list({r[0]: r for r in R}.values()):
    if _old in _M232b or any((n if n.startswith("Percolator") else V + n) in _M232b for n in _news):
        add(_old, _news, _verdict, _P232b + _reason)

# ---------------- e37bfd9..0991e38 (#232 P17: PercolatorVault Op 3 WithdrawVault rebuilt on lean-svm
# Query.CpiUpdate2 (withdrawQuery / withdrawClock / withdrawCompute / withdrawAfter); vault ELF re-pinned 70640
# 3e79c6b2 -> 72992 0030eca5 (reproduced by our autobuild, still 2 sol_log_64_ sites = no new event); new
# withdrawVault_{bounded,safe,route,zero_verified,zero_refines,zero_checked} (verify_local only, no verify_cpi);
# lean-svm 5430cfc unchanged) ----------------
# Review: proof-ledger/REVIEW-0991e38.md. Checker before: 19 same, 1 changed, 5 missing-unreviewed, 207 ok, 528 WEAKER.
# 4 targets statement+ctx identical (minPayout only re-spells WithdrawPlan as InsuranceModule.WithdrawPlan, the
# same type): re-pinned, verdicts unchanged. 2 targets lose ties: WithdrawChecks (nav_bounds' conclusion) and
# payout_le_spot_equity now existentially bind (a : WithdrawRead) (b : WithdrawPlan) with only a.burnSh/a.totSh
# tied to s, so the exact share/receipt/pending stores, the NAV-tied cap (nav_bounds) and the CPI tail's
# nMkts/bump are no longer concluded -> WEAKER. Compile-gated on proofs-0991e38.
_P17 = ("e37bfd9..0991e38 re-pin (#232 P17 Vault Op 3 -> Query.CpiUpdate2, ELF 0030eca5 reproduced; stmt+ctx "
        "identical; same single-fault codes/writes, multi-fault order changed, no new event). ")
_M17 = {V + n for n in (
    'TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_sound',
    'PromiseCompBackwardSafety.handleWithdrawK_minPayout_enforced',
    'PromiseCompBackwardSafety.pvWithdraw_requires_owner_signer',
    'PromiseVaultDelayedExitFwd.vault_cancel_withdraw_exists')}
for _old, _news, _verdict, _reason in list({r[0]: r for r in R}.values()):
    if _old in _M17 or any((n if n.startswith("Percolator") else V + n) in _M17 for n in _news):
        add(_old, _news, _verdict, _P17 + _reason)
_prev17 = {r[0]: r for r in R}
for _old, _new, _why in (
        ("TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity",
         "PromiseCompBackwardSafety.handleWithdrawVault_payout_le_spot_equity",
         "pricing kept and now read at entry state s (cap = equityOf pfl s, live = burn*equity/shares, "
         "b.payout <= equity, QueuePrice s ... b.payout), but (a : WithdrawRead) (b : WithdrawPlan) are free "
         "existentials: the vault/receipt stores are `withdrawVaultWrites a slot b` / `withdrawReceiptWrites a slot b` "
         "with b.newTotSh/newRecSh/newVaultPend/... untied (was storeU64 totalShares (shares - burn), "
         "pvApplyWithdrawReceipt (curSh - burn), the pending store), and the CPI tail's nMkts (a.preIm) and bump "
         "(a.bump) are untied. The exact share burn / receipt update claimed by the prior verdict is LOST. Ask #232: "
         "conclude withdrawQuery.run = .ok a s and withdrawComputeRun a slot = .ok b"),
        ("TypedCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds",
         "AbstractCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds",
         "statement text identical but WithdrawChecks was rewritten: cap = a.freeCap + a.lockedMm with a free "
         "(only a.burnSh, a.totSh tied to s; capNav from loadFreshPvNav is unused), so live <= cap no longer bounds "
         "the payout by the NAV load; the delay gate is over untied a.delay/pendingSh/unlockSlot; stores are over "
         "untied b (was the exact shares - burn store + pvApplyWithdrawReceipt args, queueIn->queueOut chained)")):
    _o = _old if _old.startswith("Percolator") else V + _old
    _pr = _prev17.get(_o)
    add(_old, [_new], "WEAKER", "e37bfd9..0991e38 (#232 P17 Op 3 -> CpiUpdate2): " + _why
        + (" || prior: " + _pr[2] + ": " + _pr[3] if _pr else ""))

# ---------------- 0991e38..f24f347 (#241 fix: Vault Op 3 backward strength restored; P18 H1a shared Core
# transfer lemmas + coreCollatContract (standalone, not tied to Core.dispatch); Verify-only, ELF unchanged) ----------------
# Review: proof-ledger/REVIEW-f24f347.md. Checker before: 19 same, 1 changed, 1 missing-unreviewed, 211 ok, 528 WEAKER.
# Both #241 rows now conclude withdrawQuery.run (cursor) s = .ok a s (a fully determined; withdrawQuery_run_ok
# public: all 18 fields = s reads) and withdrawComputeRun a slot _ = .ok b queueOut (b determined) plus explicit
# b.newTotSh/newRecSh/newVaultPend/newCum/newRecPend equations. Residual: cap (entry-state pfl reads) is not tied to
# loadFreshPvNav's capNav (no public pfl frame s -> freshOut/spotIn; freshNav only describes the final state).
# spot_equity: every loss cited at 0991e38 fixed -> STRONGER restored (residual noted). nav_bounds: navIn is free in
# WithdrawChecks, so the NAV-load tie cited at 0991e38 is not derivable -> stays WEAKER, reason narrowed.
# Compile-gated on proofs-f24f347 (nothing compiled here).
_prev18 = {r[0]: r for r in R}
for _old, _new, _verdict, _why in (
        ("TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity",
         "PromiseCompBackwardSafety.handleWithdrawVault_payout_le_spot_equity", "STRONGER",
         "a/b pinned (withdrawQuery.run ... s = .ok a s, withdrawComputeRun a slot priceIn = .ok b queueOut) + exact "
         "b.newTotSh = shares - burn, newRecSh = curSh - burn, newVaultPend/newRecPend/newCum over s reads; CPI "
         "tail a.preIm/a.bump now determined by s. Pricing as at 0991e38 (cap = equityOf pfl s, capNav = equityOf "
         "spotIn, live = burn*equity/shares, QueuePrice s). #241 ask met; prior verdict restored. Residual: equity "
         "is equityOf pfl s while the spot check ran on spotIn; capNav = equityOf spotIn untied to cap (no public "
         "pfl frame), the state chain s -> c -> navIn -> spotIn is concrete"),
        ("TypedCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds",
         "AbstractCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds", "WEAKER",
         "#241 reads/plan/stores RESTORED: WithdrawChecks pins a (withdrawQuery.run, delay/freeCap/lockedMm/burnSh/"
         "totSh = s reads) and b (withdrawComputeRun a slot navOut = .ok b queueOut, exact share/pending/receipt/"
         "accrual fields); delay gate over pinned a; cap = s capital + lockedMm (no-wrap). Still WEAKER on ONE "
         "conjunct vs e37bfd9: payout is priced by entry-state cap while capNav (loadFreshPvNav output, = freshOut "
         "capital + lockedMm) is untied to it, and navIn is free, so 'cap comes from the NAV load' is not concluded "
         "(no public pfl frame). Ask: cap = capNav (or pfl frame s -> freshOut)")):
    _o = V + _old
    _pr = _prev18.get(_o)
    add(_old, [_new], _verdict, "0991e38..f24f347 (#241 restore): " + _why
        + (" || prior: " + _pr[2] + ": " + _pr[3] if _pr else ""))

# ---------------- f24f347..44b620b (P19 H1a: Core Op 7 collat_invoke stack (callee-side, unused by Vault) + #241
# capNav tie; Verify-only, ELF unchanged) ----------------
# Review: proof-ledger/REVIEW-44b620b.md. Checker before: 19 same, 1 changed, 1 missing-unreviewed, 211 ok, 528 WEAKER.
# spot_equity adds (s.stackSp <= pfl.dataPtr -> no-wrap -> capNav = cap): residual narrowed to a layout-conditional
# tie -> stays STRONGER. WithdrawChecks pins navIn (getClockSlot s / pvDepositMktCount / mktStart / mCtx chain from s),
# so the tie is now DERIVABLE via public PromiseVaultWithdrawStack.withdraw_nav_mem_above, but only under
# 256 <= s.stackSp, s.stackSp <= pfl.dataPtr and no-wrap (none assumed by nav_bounds) and it is NOT concluded ->
# stays WEAKER, reason narrowed. Compile-gated on proofs-44b620b (nothing compiled here).
_prev19 = {r[0]: r for r in R}
for _old, _new, _verdict, _why in (
        ("TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity",
         "PromiseCompBackwardSafety.handleWithdrawVault_payout_le_spot_equity", "STRONGER",
         "adds conjunct (s.stackSp.toNat <= pfl.dataPtr.toNat -> pfl.dataPtr + PflOff.size < 2^64 -> capNav = cap), "
         "proved via withdraw_nav_mem_above (clock/mCtx/loadFreshPvNav touch only stack < s.stackSp); every other "
         "conjunct and the hSp premise unchanged. Residual narrowed: the cap/capNav tie is conditional on the account "
         "buffer lying above the entry stack pointer (a layout fact hSp does not give)"),
        ("TypedCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds",
         "AbstractCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds", "WEAKER",
         "WithdrawChecks now pins navIn: getClockSlot s = .ok slot clkOut, pvDepositMktCount ... clkOut, mktStart, "
         "mCtx stackAlloc/store chain clkOut -> navIn (navIn no longer free). capNav = cap is DERIVABLE from public "
         "withdraw_nav_mem_above + readU64_eq_of_mem_agree, but only under 256 <= s.stackSp, s.stackSp <= "
         "pfl.dataPtr and no-wrap, none of which nav_bounds assumes, and the tie is not concluded. Still WEAKER on "
         "that ONE conjunct vs e37bfd9 (payout priced by the NAV-load output). Ask: add spot_equity's conditional "
         "capNav = cap conjunct to WithdrawChecks")):
    _o = V + _old
    _pr = _prev19.get(_o)
    add(_old, [_new], _verdict, "f24f347..44b620b (#241 capNav tie): " + _why
        + (" || prior: " + _pr[2] + ": " + _pr[3] if _pr else ""))

# ---------------- 44b620b..4e85373 (#230 "Fixes": Vault Op 3 paying path via Query.CpiUpdate2.verify_cpi +
# CpiWriteback.of_forwarded_words2_spl; legacy linked_withdraw / delayed_settlement / paying_reaches_core / dust_burn /
# idle_reaches_core / Paid / MarketChecks DELETED; new withdrawVault_cpi_{writeback,validates,settled,checked},
# VaultCoreLedger / VaultClockWitness / CollatFreshFor, delayed_settlement_of_ledger; Verify-only, ELF unchanged) ----------------
# Review: proof-ledger/REVIEW-4e85373.md. Checker before: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER
# (clean only because the 7 vault exit rows carried no pins). Admitted / CalleeFunds / post-call ExitGate are gone
# (Admitted proved via collat_invoke against Registered.dispatch = Core.dispatch; exit gate is pre-state pflExitGate;
# collat_post_pfl_exit_gate hRead discharged from the writeback). Not restored: (1) VaultClockWitness (:641) assumes the
# withdrawClock run (fresh NAV + spot scan = old MarketChecks), never constructed, not even for idle (idle_reaches_core
# discharged it at 44b620b); (2) CollatFreshFor (:538) is universally quantified over the marshalled callee (vs.length = 7
# allowed, cs.slot free: lean-svm premises are memory-only), so it fails for any active non-flat leg (Kernels.lean:397) -> the
# "open 0 < m <= 8" claim is vacuous, coverage idle-only; (3) hPartial (burn < receipt.shares) on every new theorem: full
# exit with receipt close + rent refund has NO forward theorem (was in Ready.burned/closeReceipt at 44b620b). Pinned so drift
# trips the checker. Compile-gated on proofs-4e85373 (nothing compiled here).
_P20 = ("44b620b..4e85373 (#230 verify_cpi, Verify-only, ELF unchanged): replacements PromiseVaultPayFwd."
        "withdrawVault_cpi_settled (:2421) / _checked (:2671) / delayed_settlement_of_ledger (:2888) / withdrawVault_zero_checked "
        "(:398). FIXED vs efc1e78 residual: Admitted, CalleeFunds, post-call ExitGate, site/staged existentials, cpiHandler premise "
        "(Registered.dispatch = Core.dispatch, collat_invoke, hRead discharged); conclusions now exact chain-level debits/credit, "
        "LedgerFunds, Protects, ELF lift. Still WEAKER vs the 1fe22d9 rows: (1) VaultClockWitness (:641) assumes withdrawClock "
        "succeeds (NAV + spot scan, old MarketChecks), never discharged even for idle; (2) CollatFreshFor (:538, in VaultCoreLedger "
        ":636) quantifies over all marshalled callee states; cs.slot is free (lean-svm ValidSerializedInput/AccountImage/MemStackOr "
        "are memory-only) so rSlot == curSlot (Kernels.lean:397) fails for any active non-flat leg: open-portfolio coverage is vacuous (baseline vault_withdraw_delayed_dispatch_general covered 1 <= m <= 8); (3) hPartial "
        "burn < receipt.shares: full exit / receipt close + rent refund (44b620b Ready.burned full branch :741) has no forward "
        "theorem (backward only), zero-payout also partial-only and Prefix 11. Delayed path takes post-wait ledger premises (as insurance). "
        "Source-level verify_cpi + ELF lift; compile-gated. Still WEAKER")
_NEW20 = ["PromiseVaultPayFwd.withdrawVault_cpi_settled", "PromiseVaultPayFwd.withdrawVault_cpi_checked",
          "PromiseVaultPayFwd.delayed_settlement_of_ledger", "PromiseVaultPayFwd.withdrawVault_zero_checked"]
for _old in ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
             "TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _NEW20, "WEAKER", _P20 + " || prior: " + _v + ": " + _r[:400])

# ---------------- 4e85373..a148dd5 (P21 H1, #203/#232: PercolatorVault Op 7 RequestVaultAmmExit / Op 8
# CancelVaultAmmExit rebuilt on lean-svm Query (ammExitBaseQuery / requestAmmExitQuery / cancelAmmExitQuery /
# runVaultAmmExit); vault ELF byte-identical 72992 0030eca5, reproduced by our autobuild; new *_bounded / *_sound / *_dispatch /
# *_ok_sound appended to PromiseVaultDelayedExitFwd (+198/-0); lean-svm 5430cfc unchanged) ----------------
# Review: proof-ledger/REVIEW-a148dd5.md. Checker before: 19 same, 0 changed, 9 missing-unreviewed, 210 ok, 522 WEAKER.
# All 9 stale pins (7 vault exit rows -> PromiseVaultPayFwd.*, entry_ok_iff -> certified_percolatorVault_withdraw_sound,
# vault_cancel_dispatch_exists -> vault_cancel_withdraw_exists) are statement+ctx identical: PromiseVaultPayFwd and
# TypedCertifiedPercolatorVault untouched, the DelayedExitFwd additions sit after :1035 (vault_cancel_withdraw_exists :910);
# fingerprints moved only through PercolatorVault.dispatch -> handleRequest/CancelVaultAmmExit. Re-pinned, verdicts
# unchanged. op7/op8 audit rows: new backward dispatch theorems pinned, still WEAKER (LocalTxSetup premise, stop at the
# CPI handoff). Compile-gated on proofs-a148dd5 (nothing compiled here).
_P21 = ("4e85373..a148dd5 re-pin (P21 Vault Ops 7/8 -> Query, ELF byte-identical 0030eca5 reproduced by our autobuild; stmt+ctx identical; "
        "fingerprint moved only via PercolatorVault.dispatch -> Ops 7/8 handlers, same checks/codes/order/CPI). ")
_M21 = {V + n for n in _NEW20 + [
    'TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_sound',
    'PromiseVaultDelayedExitFwd.vault_cancel_withdraw_exists']}
for _old, _news, _verdict, _reason in list({r[0]: r for r in R}.values()):
    if any((n if n.startswith("Percolator") else V + n) in _M21 for n in _news):
        add(_old, _news, _verdict, _P21 + _reason)
_prev21 = {r[0]: r for r in R}
for _old, _news, _why in (
        ("TypedVaultAuditSpecs.op7_full_preconditions_and_ungriefability",
         ["PromiseVaultDelayedExitFwd.vault_request_amm_exit_ok_sound",
          "PromiseVaultDelayedExitFwd.vault_request_amm_exit_dispatch"],
         "PARTIAL restore: vault_request_amm_exit_ok_sound concludes RequestAmmExitOk (same conjuncts as the 1fe22d9 "
         "row: totSh > 0, 0 < pendSh <= totSh, no-wrap cap, exact pendVal (UInt64.ofNat of the Nat quotient = baseline toNat equation since pendSh <= totSh and cap does not wrap), shortfall disjunction, 6 key/owner/size/magic "
         "ties, ammCtx owner + writable; plus vault owner/size/magic) at PercolatorVault.dispatch level over Query.inputs. "
         "Still WEAKER: premise LocalTxSetup (all keys distinct, well-formed serialization) + 5 <= ms.length, where the "
         "baseline held for any input with 8 <= stackSp; stops at the cpiVaultAmmExit handoff (no CPI success / matcher "
         "effect)"),
        ("TypedVaultAuditSpecs.op8_full_preconditions_and_symmetric_ungriefability",
         ["PromiseVaultDelayedExitFwd.vault_cancel_amm_exit_ok_sound",
          "PromiseVaultDelayedExitFwd.vault_cancel_amm_exit_dispatch"],
         "PARTIAL restore: vault_cancel_amm_exit_ok_sound concludes AmmExitAccountsOk + totalPendingShares = 0 "
         "(Op 8 semantics since a5dd64b #189; implies the baseline's left disjunct, and the same 6 key/owner/size/magic "
         "ties + ammCtx owner/writable) at dispatch level. Still WEAKER: LocalTxSetup premise (all keys distinct) vs "
         "any-input baseline; stops at the cpiVaultAmmExit handoff")):
    _o = V + _old
    _pr = _prev21.get(_o)
    add(_old, _news, "WEAKER", "4e85373..a148dd5 (P21 Ops 7/8 -> Query): " + _why
        + (" || prior: " + _pr[2] + ": " + _pr[3][:600] if _pr else ""))

# ---------------- a148dd5..56d60c7 (P22 H1b, "Closes #243": CollatFreshFor re-stated over the marshalled callee
# (cs.slot = c.slot, vs.length = 7 + m, trailing AccountImages) + collatFresh_of_open + collatFresh_open_witness (m = 1,
# active long leg); VaultClockWitness replaced by pure pre-state VaultClockReady (totalIm = 0, capital + lockedMm fits,
# all 8 leg active bytes = 0; only builder VaultClockReady.of_idle = anonymous constructor); PromiseCoreDebitFwd -85
# (linked_paid dropped: a projection of linked_paid_exact); Verify-only, ELF unchanged) ----------------
# Review: proof-ledger/REVIEW-56d60c7.md. Checker before: 19 same, 0 changed, 7 missing-unreviewed (stale pins on
# settled/checked/delayed), 212 ok, 522 WEAKER. Clock half is real (no SvmState/TxExecState premise) but idle-only;
# the open-leg CollatFreshFor witness cannot reach settled (its leg 0 active = 1 refutes VaultClockReady.idleLegs), so the
# settled/checked/validates/delayed premise set is inhabited only with no active leg (m > 0 only as extra trailing
# markets). Open-leg vault exit coverage moved from vacuous (a148dd5) to explicitly excluded; hPartial (#242) unchanged.
# Re-pinned WEAKER. Compile-gated on proofs-56d60c7 (nothing compiled here).
_P22 = ("a148dd5..56d60c7 (P22 'Closes #243', Verify-only, ELF unchanged): replacements PromiseVaultPayFwd."
        "withdrawVault_cpi_settled (:4001) / _checked (:4218) / delayed_settlement_of_ledger (:4436) / withdrawVault_zero_checked "
        "(:402). FIXED vs a148dd5: VaultClockWitness (assumed withdrawClock exec) gone; VaultClockReady (:1608) is pure pre-state "
        "chain data (totalIm = 0, capital + totalLockedMm < 2^64, all 8 leg active bytes = 0), withdrawClock proved from it "
        "(withdrawClock_of_ready); CollatFreshFor (:544) now pins cs.slot = c.slot, vs.length = 7 + m, trailing AccountImages, "
        "with collatFresh_of_open and a concrete m = 1 open-leg witness (collatFresh_open_witness :1337); WithdrawSettled keeps "
        "every a148dd5 conjunct and adds Nat-exact Core debits. Still WEAKER vs the 1fe22d9 rows: (1) VaultClockReady.idleLegs "
        "forbids any active leg (even flat ones, which withdrawClock's scan handles), so the settled/checked/validates/delayed "
        "premise set is idle-only; the open-leg witness refutes VaultClockReady and never instantiates settled; docstrings "
        "(:3707, :3990) and README 'open 0 < m <= 8' overclaim (m > 0 only as extra trailing markets with no active leg); "
        "baseline vault_withdraw_delayed_dispatch_general covered open legs; (2) hPartial burn < receipt.shares unchanged (#242: "
        "full exit / receipt close + rent refund has no forward theorem). Source-level verify_cpi + ELF lift; compile-gated. Still WEAKER")
for _old in ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
             "TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _NEW20, "WEAKER", _P22 + " || prior: " + _v + ": " + _r[:400])

# ---------------- 56d60c7..9b54e80 (P23 H1b, "Closes #242": full-burn WithdrawVault receipt closure + rent refund;
# Ops 7/8 dispatch/ok_sound re-stated over sPreCpi S cpiH for ANY CPI handler; Verify-only, ELF unchanged) ----------------
# Review: proof-ledger/REVIEW-9b54e80.md. Checker before: 19 same, 0 changed, 2 missing-unreviewed (op7/op8 stale pins),
# 212 ok, 527 WEAKER. Erratum to REVIEW-a148dd5: the a148dd5 *_ok_sound were over sigma S = serializeTx, whose cpiHandler
# is lean-svm defaultCpiHandler (rc = 1 for 1-byte data [3]/[4] on every program key: unknown -> (1, mem), System needs
# >= 4 bytes, SPL op 3 needs 9, op 4 unhandled; sysInvokeSignedC returns .err rc), so the matcher CPI in cpiVaultAmmExit always failed and hOk (dispatch = .ok) was unsatisfiable: vacuous. Now for all cpiH
# (cpiH := defaultCpiHandler recovers the old statement): equal-or-stronger, non-vacuous. Vault exit rows: hPartial gap
# closed (full_cpi_* for 0 < pay from the same pre-state premises + hFull + hLamFit; full_zero_* for pay = 0 but over
# the assumed withdrawClock execution `time`, as partial withdrawVault_zero_*); VaultClockReady unchanged, idle-only
# (#244 open). Not restored. Compile-gated on proofs-9b54e80 (nothing compiled here).
_P23 = ("56d60c7..9b54e80 (P23 'Closes #242', Verify-only, ELF unchanged): full-burn (burn = receipt.shares) forward theorems "
        "added and pinned: withdrawVault_full_cpi_settled (:6839) / _checked (:7135) / delayed_full_settlement_of_ledger (:7181) "
        "(0 < pay; same VaultCoreLedger / Registered / member / VaultClockReady premises as the partial trio, hPartial -> hFull "
        "ixReq = shares + hLamFit owner+receipt lamports < 2^64; WithdrawFullSettled = all 7 #200 effects minus the receipt-field "
        "updates plus c'.accts receipt = none, receipt lamports 0 / data empty, owner lamports + receipt lamports in UInt64 and Nat, "
        "recOf.owner = owner) and withdrawVault_full_zero_settled (:5648) / _checked (:5758) (pay = 0, Prefix 11, same closure "
        "conclusions; clock NOT discharged: takes TxExecState `time` on withdrawClock, as partial withdrawVault_zero_*; no delayed "
        "zero composition). No concrete witness of either premise set. The #242 gap (hPartial) is closed. Still WEAKER vs the "
        "1fe22d9 rows: VaultClockReady is unchanged and idle-only (#244 open), so every paying exit theorem, partial or full, "
        "excludes any active leg; zero-payout keeps an assumed clock execution. Source-level verify_cpi + ELF lift; compile-gated")
_NEW23 = _NEW20 + ["PromiseVaultPayFwd.withdrawVault_full_cpi_settled", "PromiseVaultPayFwd.withdrawVault_full_cpi_checked",
                   "PromiseVaultPayFwd.delayed_full_settlement_of_ledger", "PromiseVaultPayFwd.withdrawVault_full_zero_checked"]
for _old in ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
             "TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _NEW23, "WEAKER", _P23 + " || prior: " + _v + ": " + _r[:400])
_prev23 = {r[0]: r for r in R}
for _old, _news, _why in (
        ("TypedVaultAuditSpecs.op7_full_preconditions_and_ungriefability",
         ["PromiseVaultDelayedExitFwd.vault_request_amm_exit_ok_sound",
          "PromiseVaultDelayedExitFwd.vault_request_amm_exit_dispatch"],
         "vault_request_amm_exit_ok_sound / _dispatch now over sPreCpi S cpiH for every CPI handler. ERRATUM a148dd5: the "
         "pinned ok_sound was over sigma S (defaultCpiHandler: rc = 1 for the 1-byte [3] CPI on every program key, System/SPL included), so its hOk was unsatisfiable and the "
         "a148dd5 'PARTIAL restore' rested on a vacuous theorem; it is non-vacuous only from 9b54e80. Conclusion unchanged "
         "(RequestAmmExitOk, all baseline conjuncts). Still WEAKER: LocalTxSetup + 5 <= ms.length premise vs any-input baseline; "
         "stops at the cpiVaultAmmExit handoff (no matcher effect)"),
        ("TypedVaultAuditSpecs.op8_full_preconditions_and_symmetric_ungriefability",
         ["PromiseVaultDelayedExitFwd.vault_cancel_amm_exit_ok_sound",
          "PromiseVaultDelayedExitFwd.vault_cancel_amm_exit_dispatch"],
         "vault_cancel_amm_exit_ok_sound / _dispatch now over sPreCpi S cpiH for every CPI handler. ERRATUM a148dd5: vacuous "
         "there (defaultCpiHandler gives rc = 1 for the 1-byte [4] CPI on every program key, so hOk unsatisfiable); non-vacuous from 9b54e80. Conclusion unchanged "
         "(AmmExitAccountsOk + totalPendingShares = 0). Still WEAKER: LocalTxSetup premise; stops at the cpiVaultAmmExit handoff")):
    _o = V + _old
    _pr = _prev23.get(_o)
    add(_old, _news, "WEAKER", "56d60c7..9b54e80 (P23 Ops 7/8 sPreCpi fix): " + _why
        + (" || prior: " + _pr[2] + ": " + _pr[3][:600] if _pr else ""))

# ---------------- 9b54e80..9d8b384 (P24 "Closes #244, #230": VaultClockReady idle | openPfl inductive + of_open builder;
# withdrawVault_cpi_settled_open_witness; Verify-only, ELF unchanged) ----------------
# Review: proof-ledger/REVIEW-9d8b384.md. Checker before: 19 same, 0 changed, 7 missing-unreviewed (vault exit pins stale via
# VaultClockReady tdeps + room 1337 -> 1377), 212 ok, 522 WEAKER. VaultClockReady.idle = the old structure verbatim, so every
# theorem taking it is equal-or-stronger; room +40 B on *_validates / *_checked is benign (settled instantiates sp = STACK_MEM_HI).
# Not restored: (a) MarketSpotReady's STATUS_ACTIVE arm needs FEED_PYTH_V2 with expo = 0 and flags&1 = 0 (pinFid off); live mainnet
# r16 BTC/ETH PriceUpdateV2 feeds have expo = -8 and the r16 AMM ctx pins both feed ids (flags = 1) (read 12-19), parseOracleFeed's negative-expo / Chainlink / Switchboard branches are
# uncovered, so an open-leg exit on a live market has no forward theorem; (b) totalIm = 0 with an active flat leg (posPnl or
# lockedMm != 0, kept by freeLegIfEmpty) fits neither constructor; (c) pay = 0 still assumes withdrawClock `time`. Compile-gated.
_P24 = ("9b54e80..9d8b384 (P24 'Closes #244/#230', Verify-only, ELF unchanged): VaultClockReady is now inductive idle | openPfl; "
        "idle = old structure verbatim, so withdrawVault_cpi_settled / delayed_settlement_of_ledger / full_cpi_settled / "
        "delayed_full_settlement_of_ledger are equal-or-stronger (statements byte-identical); *_validates / *_checked room 1337 -> 1377 "
        "(benign, settled uses sp = STACK_MEM_HI). VaultClockReady.of_open builds the open case from pre-state Chain facts only "
        "(OpenCoreLegFresh per active non-flat leg, NAV/cap/pnl fits, ammCtx key/owner/size/magic/non-dup, MarketSpotReady per market, "
        "wm.length = 12 + 2m). withdrawVault_cpi_settled_open_witness inhabits the full settled premise set (VaultCoreLedger incl. "
        "CollatFreshFor via collatFresh_of_open, Registered, LedgerFunds, en, hPartial, VaultClockReady.of_open) at m = 1 with an "
        "active long leg rawBasis 1e6, lastRefreshSlot = c.slot, ACTIVE market + Pyth V2 expo 0 feed, pay 105000; instant (delay 0) "
        "and partial only (no delayed open-leg witness). Still WEAKER vs the 1fe22d9 rows: (a) MarketSpotReady ACTIVE arm = FEED_PYTH_V2 with expo = 0 and "
        "flags&1 = 0 (pinFid off) only (live r16 feeds expo = -8 and feed-id pinned; Chainlink / Switchboard / negative-expo branches uncovered), so open legs on "
        "live markets are covered only via winddown/resolved; (b) totalIm = 0 with an active flat leg (pending posPnl, realizeWinnerPnl) is in neither constructor; "
        "(c) zero-payout full_zero_* / withdrawVault_zero_* still take the withdrawClock `time` execution; no full-burn or delayed "
        "witness. Compile-gated on proofs-9d8b384")
_NEW24 = _NEW23 + ["PromiseVaultPayFwd.VaultClockReady.of_open", "PromiseVaultPayFwd.withdrawVault_cpi_settled_open_witness"]
for _old in ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
             "TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _NEW24, "WEAKER", _P24 + " || prior: " + _v + ": " + _r[:400])

# ---------------- 9d8b384..9f979cd (P25 H1 "(#232, #240)": pin lean-svm 5430cfc -> be6aa01 (VerifiedHandler DSL);
# private dedups in PromiseVaultPayFwd / PromiseVaultDelayedExitFwd / PromiseInsBufWithdrawCpi; Verify-only, ELF pins unchanged) ----------------
# Review: proof-ledger/REVIEW-9f979cd.md. Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER.
# All 130 public theorems in the 5 touched files: statement and fingerprint identical (only private helpers added/removed;
# InsuranceContract / PromiseInsBufDelayedExitFwd pass c.slot to the generalized lean-svm Query.Update.enabled / verifySlots).
# No row changes: nothing re-pinned, nothing restored; full-burn family not merged (still separate full_* theorems). Compile-gated.

# ---------------- 9f979cd..3253253 (P26 H1 "(#232/#240)": AbstractInsuranceSpecs withdraw peel -> Query.CpiUpdate2.performs;
# Verify-only, AbstractInsuranceSpecs -120, ELF pins and lean-svm pin unchanged) ----------------
# Review: proof-ledger/REVIEW-3253253.md. Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER.
# All surviving decls statement-identical (incl. the PRIVATE withdrawalKRun, 67-line statement diffed by hand; the
# compiled_withdraw_* promises are type_of% of it). Removed: public Kit.withdrawQueryRun_ok (unreferenced, not a ledger row),
# private pubkeyEq_eval / readU64_writeU64_off_ne. No row changes. Audit surface (insurance) 5121 unchanged. Compile-gated.

# ---------------- 3253253..1ae80c7 (P27 "Closes #246": MarketSpotReady ACTIVE arm via pythScaleOk (-18 <= expo <= 6,
# pinFid = flags&1 -> feedId match); VaultClockReady.idle = every active leg flat + posPnl/nav fits; zero-payout clock
# discharged from VaultClockReady; flat witness; Verify-only, ELF + lean-svm pin unchanged) ----------------
# Review: proof-ledger/REVIEW-1ae80c7.md. Checker before: 19 same, 0 changed, 7 missing-unreviewed (fingerprints moved via
# VaultClockReady / MarketSpotReady tdeps; settled / checked / delayed statements byte-identical), 212 ok, 522 WEAKER.
# Old idle => new idle (of_idle kept), old expo-0/unpinned arm => pythScaleOk arm, so the settled family is equal-or-stronger.
# Zero-payout family: TxExecState `time` -> VaultClockReady (Prefix 11 -> Prefix (11+m)). Not restored (per row below).
_P27 = ("3253253..1ae80c7 (P27 'Closes #246', Verify-only, ELF unchanged): MarketSpotReady ACTIVE arm now = any Pyth V2 feed "
        "parseOracleFeed accepts (pythScaleOk mirrors scaleU64ToE6 / scaleU64ToE6Ceil / positive-expo branch, -18 <= expo <= 6; "
        "flags&1 != 0 -> feedId = ammSlot.feedId, i.e. pinFid); VaultClockReady.idle = totalIm = 0 + every active leg SIDE_FLAT + "
        "posPnl / nav fits (of_idle_flat; old all-inactive of_idle kept). withdrawVault_cpi_settled_open_witness: ACTIVE market, "
        "flags = 1 pinned feed id, expo -8, price 1e8 / conf 501 -> feedP 1e6 / feedC 6, pay 105000; "
        "withdrawVault_cpi_settled_flat_witness: m = 0, totalIm = 0, active-flat leg posPnl 25000, pay 100000; both call "
        "withdrawVault_cpi_settled with every premise concrete. withdrawVault_zero_* / full_zero_* now take VaultClockReady "
        "instead of the withdrawClock `time` execution (#242 clock residual closed). Chainlink / Switchboard ACTIVE feeds still "
        "excluded (r16 uses Pyth V2 only). totalIm = 0 with an active non-flat leg fits neither constructor but is unreachable (creditLegRaw always leaves raw > 0, IM floor minMm > 0; modulo #245). Still WEAKER vs the 1fe22d9 rows: no witness for full-burn (full_cpi_* / full_zero_*), "
        "pay = 0, the matured-delay (Or.inr pending/unlock) Enabled branch, or _checked (CheckedCursorRuntimeObligations); "
        "delayed_settlement_of_ledger / delayed_full_settlement_of_ledger (since 9d8b384) fix next = advanceSlot(request) with read-only pfl, so for delay > 0 their VaultClockReady-at-next "
        "premise is unsatisfiable whenever an active non-flat leg exists (lastRefreshSlot = c.slot != next.slot): matured "
        "open-leg exits only via single-tx settled + Or.inr on a re-cranked state. Compile-gated on proofs-1ae80c7")
_NEW27 = _NEW24 + ["PromiseVaultPayFwd.VaultClockReady.of_idle_flat",
                   "PromiseVaultPayFwd.withdrawVault_cpi_settled_flat_witness"]
for _old in ["TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
             "TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _NEW27, "WEAKER", _P27 + " || prior: " + _v + ": " + _r[:400])

# ---------------- 1ae80c7..fad1533 (P28 H1 "#247 C0": AuditChecker + AuditSvm + Core/{Impl,Audit,Proofs,Abi}/Core.lean
# + Core/Check.lean; no program module, Verify file or manifest touched -> ELF unchanged, Verify 59,518 +0) ----------------
# Review: proof-ledger/REVIEW-fad1533.md. Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER.
# No row changes, nothing re-pinned: the 4 new Core promises (BooksTrace / BooksExact / WithdrawSafe7 / OracleOk) are over
# coreModel (private Percolator.AuditSvm DSL, unlinked to Core.Dispatch / ELF), so they restore no ledger row.

# ---------------- fad1533..4b9f90e (P29 H1 "#247 pivot to REAL Core.dispatch"): AuditChecker rewrite + AuditCheckerNeg
# fixtures; AuditSvm (toy coreModel) deleted; Core/{Impl,Audit,Proofs,Abi}/Core.lean now ops 14 + 22 on Core.dispatch ----------------
# Review: proof-ledger/REVIEW-4b9f90e.md. No program module, Verify file or manifest touched -> ELF unchanged, Verify 59,518 +0.
# Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER. No row changes, nothing re-pinned:
# StartWindDown / SetPortfolioMatcher frames do not state globalInv, so token2022_{startWindDown,setPortfolioMatcher}_preserves_globalInv
# (ca1d7ab REMOVED, WEAKER) stay as is; the C0 funds promises (BooksTrace / BooksExact / WithdrawSafe7 / OracleOk) were deleted.

# ---------------- 4b9f90e..0686163 (P30 H1 "#247 C2 #1"): Op 7 WithdrawCollateral on the real Core.dispatch
# (Core/{Impl,Audit,Proofs}/Withdraw.lean + Abi #guards; AuditChecker +3 whitelist lines) ----------------
# Review: proof-ledger/REVIEW-0686163.md. No program module, Verify file or manifest touched -> ELF unchanged, Verify 59,518 +0.
# Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER. No row changes, nothing re-pinned:
# the op 7 promises are backward (coreOk = true ->), drop the proved token debit/credit + frame, and IM rests on an undischarged
# Sum open cachedIm <= totalIm antecedent (#245), so core_dispatch_withdrawCollateral (forward existence + exact payment),
# op7_withdraw_two_leg_live_witness (2-leg) and op7_withdraw_open_multiLeg_from_genesis (genesis) stay WEAKER.

# ---------------- 0686163..b4b24f6 (P31 H1): lean-svm be6aa01 -> d8e90a6 (#124 purge), AuditChecker on LeanSVM.Svm.Checker,
# op 22 backward frame + clear/bind handler refinements, NV tx pins ----------------
# Review: proof-ledger/REVIEW-b4b24f6.md. Verify/ byte-identical (59,518 +0), TypedCertifiedIndex unchanged, emitters untouched.
# Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER. No row changes, nothing re-pinned:
# the op 22 frame states no globalInv (token2022_setPortfolioMatcher_preserves_globalInv stays WEAKER); op 7 files identical.

# ---------------- b4b24f6..aee6d71 (P32 H1 "Closes #245"): CustodyInv's portfolio clause PflMmExact -> PflMmExact ∧
# PflMarginExact (totalMm = Σ cachedMm, totalIm = Σ cachedIm, PflFlatZero over all 8 slots incl. inactive); LockMove /
# LegMove / PflExact carried through all 21 handlers; Core/Proofs/Withdraw + core_compiled_trace_withdraw_im_at_current_marks
# (off the audit surface: Audit/Withdraw P6 still has the #245 antecedent). No program module / manifest touched -> ELF
# unchanged. Verify 59,518 -> 59,857 (+339). ----------------
# Review: proof-ledger/REVIEW-aee6d71.md. Checker before: 19 same, 1 changed, 0 missing-unreviewed, 211 ok, 529 WEAKER.
# Only change in the row's reachable defs: CustodyInv (+LegFlatZero/PflFlatZero/PflMarginExact). The 3 T22/stepFacts_core
# WEAKER rows re-pin by regeneration (same tdep; still blocked by the never-constructed Token2022HandlerPres hypothesis).
# Checker blind spot: `w.Inv` (dot-notation abbrev) is not followed, so 6 pins did not flag; the 5 EQUIVALENT rows on them
# are DEMOTED to WEAKER below (coordinator ruling: premise-side w.Inv strengthening, no compiled genesis => w.Inv). No WEAKER row restored (op 7 rows are forward / multi-leg / genesis).
_P32 = ("b4b24f6..aee6d71 (P32 'Closes #245'): w.Inv = CustodyInv now also carries PflMarginExact (totalMm/totalIm = "
        "active-leg sums, every inactive or flat leg has cachedMm = cachedIm = lockedMm = 0). Strengthened in BOTH the "
        "premise (hInv : w.Inv c) and the conclusion (CoreStepFacts: w.Inv cZ): strictly incomparable to the old statement "
        "(no longer applies to a pre-state with header/leg-sum drift); kept STRONGER because such pre-states are not reached "
        "by any TypedChainTrace from a w.Inv state (core_compiled_trace_pfl_margin_exact) and every Inv fixture "
        "(witness_inv, witChain_inv) satisfies the new clause; no compiled genesis -> w.Inv theorem exists. Compile-gated. ")
for _row in ("TypedCertifiedCore.certified_core_chain_step_preserves_globalInv",):
    _o, _n, _v, _r = [r for r in R if r[0] == V + _row][-1]
    add(_row, _n, _v, _P32 + "Verdict kept || " + _r[:500])
_P32B = ("b4b24f6..aee6d71 (P32): pin fingerprints unchanged because the checker does not follow `w.Inv`, but w.Inv = CustodyInv "
         "now also carries PflMarginExact, so the pinned trace theorem's w.Inv c0 premise is stronger (for vault_never_insolvent / "
         "no_unauthorized_outflow premise-only: strictly weaker on a c0 with header/leg-sum drift; others premise+conclusion). "
         "Kept: such c0 are not reached from any w.Inv state and every Inv fixture satisfies the clause; no compiled genesis -> "
         "w.Inv, owner call. ")
for _row in ("TypedComposition.vault_never_insolvent", "TypedComposition.programAgaveTrace_vault_never_insolvent",
             "TypedComposition.no_unauthorized_outflow", "TypedComposition.bounty_not_claimable",
             "TypedEntrypointDispatch.core_entrypoint_protocol"):
    _o, _n, _v, _r = [r for r in R if r[0] == V + _row][-1]
    add(_row, _n, "WEAKER", "w.Inv premise strengthened by aee6d71 (margin sums + flat-zero); restore when a compiled "
        "genesis/init => w.Inv theorem exists. Coordinator ruling (strict equal-or-stronger): " + _P32B
        + "|| prior " + _v + ": " + _r[:450])

# ---------------- aee6d71..36a41e8 (P32 H2a): lean-svm d8e90a6 -> 2b23f06 (Spill* validators + Svm.{Spec,Decl,Checker}:
# Witnessed / Reach.preserves_inv / ProgImpl / DEAD reports), AuditChecker +90 (ProgImpl, bijective name pairing, DEAD info),
# P5 gains classic-SPL VaultPost debit/credit/untouched (Token-2022 branch: nothing), dead verify_prefix/bounded deleted ----------------
# Review: proof-ledger/REVIEW-36a41e8.md. Verify/ byte-identical (59,857 +0), TypedCertifiedIndex unchanged, no emitter touched.
# Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 207 ok, 534 WEAKER. No row changes, nothing re-pinned:
# no compiled genesis -> w.Inv (the 5 aee6d71-demoted rows stay WEAKER); core_dispatch_withdrawCollateral gains backward exact
# payment (classic SPL) but still lacks forward existence + Token-2022; P6 keeps the #245 antecedent (Audit/Withdraw:80).
# AuditChecker: 27 same-named Svm.Checker helpers re-declared (204 lines, 15 verbatim = 90); lean-svm main a9cc73b is 2 commits past the pin.

# ---------------- 36a41e8..a4a1389 (P32 H2b): PVPF hand SHA-256/modPow PDA proof -> createProgramAddress_isValidPda
# (by decide) (-557 + 14 dead open_K*/flat_K*), aee6d71 (a) syncFlatZero/legMove_of_sync + witChain_inv Fin 8, dead sync_rule
# deleted, Core/Abi/Fixtures shared by Abi #guards + Core NV witnesses (byte-equal states) ----------------
# Review: proof-ledger/REVIEW-a4a1389.md. Verify 59,857 -> 59,237 (-620). 0 public statement changes (PVPF witnesses identical).
# Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 207 ok, 534 WEAKER. No row changes, nothing re-pinned:
# Audit/Impl/AuditChecker untouched (P6 antecedent AW:80, P5 SPL-only); still no compiled genesis -> w.Inv.

# ---------------- a4a1389..5ac4b2c (P33 H1): Core Op 6 DepositCollateral / Op 8 DepositInsurance on real Core.dispatch
# (Core/{Impl,Audit,Proofs}/Cash: P8 books+owner, P9 rejects unsigned/zero, P10 insurance books; 3 NVs), Op 7 sMid pin ----------------
# Review: proof-ledger/REVIEW-5ac4b2c.md. Verify 59,237 +0; no program module / pin touched (ELF unchanged by construction).
# Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 207 ok, 534 WEAKER. No row changes, nothing re-pinned:
# TypedTokenOwnerPin.core_deposit{,Insurance}_ownerPin stay WEAKER (P8/P10 state no OwnerPin tok = mint.owner = vault.owner;
# S12 Token-2022 trace LOST untouched; deposit promises classic-SPL only via defaultCpiHandler). All 10 deposit-named
# ledger rows checked (other 4 WEAKER = PercolatorVault / Token-2022 trace stories). Core opcode coverage 5 / 21.

# ---------------- 5ac4b2c..a81980f (P33 H2a): lean-svm 2b23f06 -> a35d0e9 (Svm.Checker Witnessed<->promise tie,
# svmDeclSurfaceMods 27, ChainExecSpec rodata overlay; unused by Percolator), globalInv_nonzero_cachedIm_witness, P5 frame ----------------
# Review: proof-ledger/REVIEW-a81980f.md. Verify 59,237 -> 59,322 (+85: witness +74, dead sync_rule re-added +11).
# Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 207 ok, 534 WEAKER. No row changes, nothing re-pinned:
# the witness is a static 3-account DB (byte-identical to Core.Abi.open{Dex,Vault,Pfl}Acct), not a trace, 0 consumers;
# still no compiled genesis/init -> w.Inv (ZTS defers initDex_establishes_globalInv to H2b), so the 5 aee6d71-demoted rows
# stay WEAKER. P5 gains unconditional others/othersNone frame (no forward existence, no Token-2022); P6 antecedent AW:86.

# ---------------- a81980f..43e8f52 (P33 H2b): compiled genesis InitDex => w.Inv (initDex_establishes_globalInv) +
# genesis_initDex_trace_globalInv (no w.Inv c0 premise) + initDex_genesis_effect / initVaultCpis_default /
# tokenInitializeAccount3_closeAuthOpt_zero; Astra trims (Fixtures reuse in the cachedIm witness, P5 lambdas) ----------------
# Review: proof-ledger/REVIEW-43e8f52.md. Verify 59,322 -> 60,064 (+742). No program module / pin / emitter touched (ELF
# unchanged by construction). Checker before: 19 same, 0 changed, 0 missing-unreviewed, 207 ok, 534 WEAKER.
# The aee6d71 restore condition ("compiled genesis/init => w.Inv") is met: the 5 demoted rows are RESTORED to EQUIVALENT on
# the reachable-from-genesis domain (the intended meaning for a deployed DEX); pins = prior pins + the 2 genesis theorems.
_P33G = ("a81980f..43e8f52 RESTORED (reachable-from-genesis only; classic SPL; old-Inv start states with margin drift are not "
         "covered, and they are unreachable): PromiseCoreCompiledBridge.initDex_establishes_globalInv proves w.Inv (full "
         "TypedChainGlobalInvAt incl. PflMarginExact/PflFlatZero, classic-SPL vault created in the same tx: owner splToken, "
         "165 B, mint = quoteMint, owner = vault PDA, state 1, no delegate, no close authority) after a successful compiled "
         "Core.dispatch Op 0 on serializeTx (defaultCpiHandler) + commitTx, from premises on the pre-state only (AgaveTxBounds, "
         "dex/vault keys, funded dex account, no market/portfolio of (progId, dexKey); CreateMarket/InitPortfolio both "
         "checkOwnedMagic the dex, so the last two hold for a fresh dexKey). genesis_initDex_trace_globalInv composes it with "
         "core_compiled_trace_preserves_globalInv: every TypedChainTrace state after genesis satisfies w.Inv with no free "
         "w.Inv c0 premise, so the pinned trace/step theorem applies at every reachable start. Caveats: (1) no witness - no "
         "concrete classic-SPL InitDex run on serializeTx exists (test92 is Token-2022 under token2022CpiHandler); (2) the "
         "checker follows neither `type_of%` nor `w.Inv`, so drift in CustodyInv / the trace theorems is not caught by the "
         "genesis pins. Compile-gated. ")
for _row, _how in (("TypedComposition.vault_never_insolvent", "stated (type_of% conjunct)"),
                   ("TypedComposition.no_unauthorized_outflow", "stated (verbatim conjunct)"),
                   ("TypedComposition.bounty_not_claimable", "stated (type_of% conjunct; vaultBal c1 = 0 not discharged)"),
                   ("TypedComposition.programAgaveTrace_vault_never_insolvent",
                    "by composition, not stated (genesis w.Inv + programAgaveTrace_preserves_globalInv)"),
                   ("TypedEntrypointDispatch.core_entrypoint_protocol",
                    "by composition, not stated (reachable w.Inv c + typed_of_exec + TypedChainStep.facts)")):
    _o, _n, _v, _r = [r for r in R if r[0] == V + _row][-1]
    add(_row, list(_n) + ["PromiseCoreCompiledBridge.initDex_establishes_globalInv",
                          "PromiseCoreCompiledBridge.genesis_initDex_trace_globalInv"], "EQUIVALENT",
        _P33G + "Form: " + _how + ". || prior " + _v + ": " + _r[:400])

# ---------------- 43e8f52..8ec3d6a (P34 H1): Cash/Withdraw promise tightening (vault/mint pins in P5/P8/P10, full SPL
# delegate authority, classic-SPL scope docstrings, Promise 11 DepositInsuranceRejectsUnsigned + NV, token legs in P8/P10 NV,
# Op 6/8 Impl mirrors checkDexVaultAndMint, Op 7 put-order swap) ----------------
# Review: proof-ledger/REVIEW-8ec3d6a.md. Verify 60,064 +0; no program module / pin / emitter touched (ELF unchanged by
# construction). Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER. No row changes,
# nothing re-pinned: core_deposit{,Insurance}_ownerPin stay WEAKER (mint/vault owner = tok extracted then dropped at
# Core/Proofs/Cash:1134/1217; classic-SPL chain domain only; S12 Token-2022 LOST untouched); Core op 7 rows need forward
# existence. Core opcode coverage 5 / 21 (11 promises).

# ---------------- 8ec3d6a..f41ccd7 (P34 H2a): genesis statements gain vaultBal c1 = 0 / splAmount = 0 and spell out the
# type_of% conjuncts; concrete classic-SPL genesis witness; .refl consumer of the trace Withdraw-IM theorem; Cash delegate
# precedence ----------------
# Review: proof-ledger/REVIEW-f41ccd7.md. Verify 60,064 -> 60,219 (+155). No program module / pin / emitter touched (ELF
# unchanged by construction). Checker before: 19 same, 0 changed, 5 missing-unreviewed (the 5 rows restored at 43e8f52: both
# genesis pins moved), 207 ok, 529 WEAKER. Both genesis statements are STRONGER (premises byte-identical, conclusions only gain
# conjuncts; the one dropped bounty conjunct recAuth + vaultBal cN <= recIn + vaultBal c1 follows from the new unconditional
# recAuth + liabilities cN <= recIn, liabilities cN = vaultBal cN and vaultBal c1 = 0), so the 5 rows stay EQUIVALENT,
# re-pinned + genesis_initDex_concrete_witness (the satisfiability evidence that was caveat (1) at 43e8f52).
_P34G = ("8ec3d6a..f41ccd7 RE-PINNED, EQUIVALENT kept (genesis statements strictly stronger: same premises; initDex_establishes_"
         "globalInv now also exports w.vaultBal c1 = 0 and (mint != native -> vault splAmount = 0 and splBal c1 = 0); "
         "genesis_initDex_trace_globalInv spells out the former type_of% conjuncts (all 3 vault_never_insolvent facts at c1, "
         "telescope, recUnauth = 0) and discharges the genesis clause: unconditional recAuth + liabilities cN <= recIn). "
         "43e8f52 caveat (1) CLOSED: genesis_initDex_concrete_witness runs real Core.dispatch Op 0 on serializeTx "
         "(defaultCpiHandler) by decide +kernel from a 3-account pre-genesis DB (zeroed program-owned dex, system payer, classic "
         "SPL mint; no vault, no markets/portfolios) and instantiates initDex_establishes_globalInv: concreteTypedWorld.Inv c1, "
         "vaultBal c1 = 0, splAmount = 0, splBal c1 = 0. Caveat (2) narrowed: the conjuncts are now checker-visible; w.Inv is "
         "still not followed. Compile-gated. ")
for _row, _how in (("TypedComposition.vault_never_insolvent", "stated (explicit conjuncts)"),
                   ("TypedComposition.no_unauthorized_outflow", "stated (verbatim conjunct)"),
                   ("TypedComposition.bounty_not_claimable",
                    "stated (explicit conjuncts; genesis clause discharged: unconditional recAuth + liabilities cN <= recIn)"),
                   ("TypedComposition.programAgaveTrace_vault_never_insolvent",
                    "by composition, not stated (genesis w.Inv + programAgaveTrace_preserves_globalInv)"),
                   ("TypedEntrypointDispatch.core_entrypoint_protocol",
                    "by composition, not stated (reachable w.Inv c + typed_of_exec + TypedChainStep.facts)")):
    _o, _n, _v, _r = [r for r in R if r[0] == V + _row][-1]
    _pins = [p for p in _n if p != "PromiseCoreCompiledBridge.genesis_initDex_concrete_witness"]
    add(_row, _pins + ["PromiseCoreCompiledBridge.genesis_initDex_concrete_witness"], "EQUIVALENT",
        _P34G + "Form: " + _how + ". || prior " + _v + ": " + _r[:300])

# ---------------- f41ccd7..aa0c6af (P35 H1): Core BufferAndIns - Ops 9 / 21 / 24 / 25 promises + NVs directly over
# real Core.dispatch (Core/{Audit,Proofs,Abi}/BufferAndIns), no Impl mirror; splV1AuthOk / amountIx hoists ----------------
# Review: proof-ledger/REVIEW-aa0c6af.md. Verify 60,219 +0; no program module / pin / emitter touched (ELF unchanged by
# construction). Checker before = after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER. No row changes,
# nothing re-pinned. Strict restore checked and refused: TypedTokenOwnerPin.core_{withdrawInsurance,depositBuffer,
# withdrawBuffer,claimReward}_ownerPin held for any handler run on any SvmState (any CPI incl. Token-2022); the new promises
# state mint.owner = vault.owner = tok only on serializeTx + defaultCpiHandler + VaultLive (PARTIAL).
# TypedBufferShortfallAccounting.compiled_{deposit,withdraw}Buffer_counter_frame held for any CpiPolicyAgave handler without
# VaultLive; the new whole-Market record equality implies cumBadDebtPaid unchanged only on the narrower domain (PARTIAL;
# a corollary of handle{Deposit,Withdraw}Buffer_gen is still PARTIAL: they take funds : TransferFunds, AVSC:14/59).
# Core opcode coverage 9 / 21 (19 promises).

# ---------------- aa0c6af..2899161 (P35 H2): Core AdminAndOracle (Ops 0 / 2 / 4 / 5 / 19) + WindDown (Ops 13 / 16 / 17)
# promises + NVs directly over real Core.dispatch, no Impl mirror ----------------
# Review: proof-ledger/REVIEW-2899161.md. Verify +0; no program module / pin / emitter touched (ELF unchanged by
# construction). Checker before: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER.
# No row changes, nothing re-pinned. Checker after = before.
# Strict restore checked and refused: TypedCloseAccountExists.closeAccount_concrete_witness (concrete Op 19 portfolio close
# on raw Core.dispatch, ok + ClosePost = MAGIC_CLOSED tombstone, zeroed data span, memory frame, dest += acc lamports, acc
# lamports 0, header totals 0, legs flat). CloseAccountAuthAndRentReturnNV (+ the universal promise) gives a concrete
# chain-level owner-signed empty-portfolio close: post accts pfl = none, dest lamports = acc + dest, other-keys frame. But
# accts = none is only the commit of lamports = 0; no pinned statement exports the tombstone / zeroed data (CloseCommit,
# AbstractSimpleSpecs:568, is deletion + lamports; MAGIC_CLOSED lives only in closeTail's raw-memory conjunct): PARTIAL.
# Forward / composed rows stay WEAKER: backward promises plus one-arm NVs do not give op13 losing/mixed, op16
# totalPosPnl = 0, op17 final sweep (Verify op17 constructive still requires posPnl < totalPosPnl), or flat-claimant
# composition. compiled_resolveMarket_counter_frame: Op 16 whole-record post implies cumBadDebtPaid unchanged only under
# LocalTxSetup + Live (old: AgaveTxBounds, handler-level) -> PARTIAL. Core opcode coverage 17 / 21 (35 promises).

# ---------------- 2899161..61e4f58 (P36 H1): deployed Core Ops 14 / 22 compiled from the VerifiedHandler DSL
# (SimpleOps.handleStartWindDown / handleSetPortfolioMatcher = unroll_handler (Impl.*Handler.run ..), kernel rfl) ----------------
# Review: proof-ledger/REVIEW-61e4f58.md. Core ELF pin 113992 B / 1b99d313.. -> 115168 B / 5fcad54f.. (TypedCertifiedCore +
# TypedCertifiedIndex, consistent); lean-svm pin a35d0e9 unchanged. Checker before re-pin: 19 same, 5 changed,
# 30 missing-unreviewed, 184 ok, 522 WEAKER. All 35 stale rows trace to 22 pinned names whose statement text and section
# context are identical at both revs (op14_startWindDown_constructive: ctx differs only in the unused local notation
# marketInput, Unit -> Fin 1); the only reachable-definition changes are the Op 14 / 22 arm of Core.dispatch
# (handleStartWindDown, handleSetPortfolioMatcher, windDownAction GONE, Impl.{startWindDown,clearMatcher,bindMatcher}Handler,
# {market,portfolio,signer}Spec, readKey, slot2, slot3) and, for the 3 certified_core_* rows, expectedElfSize /
# expectedSha256Hex. Ops 14 / 22 accept the same inputs and write the same bytes (same checks; Op 14 writes the masked
# word 0 instead of the status byte), Core/Audit is byte-identical, and the legacy raw specs (handleStartWindDown_spec,
# startWindDown_checked, setPortfolioMatcher_effect, handleSetPortfolioMatcher_spec) keep their statements. Undeclared deltas:
# both ops now emit sol_log_64(0,0,0,0,0) (Query.Update.run always emits the event) and multi-fault reject codes may
# reorder. Verdicts carry over unchanged; re-pinned at 61e4f58. Not pinned: WindDown.permissionless lost its
# commit = patch-status conjunct (now enabled only); windDown_refines + allowed still give the masked-word commit.
# Checker after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER. Core opcode coverage 17 / 21; DSL-compiled 2 / 21.

# ---------------- 61e4f58..17e495c (P36 H2): Core TradeAndLiq - Ops 10 / 11 / 23 backward promises + NVs directly over
# the hand-written Core.dispatch (Core/{Audit,Proofs,Abi}/TradeAndLiq), NOT compiled from Impl/ (no unroll_handler) ----------------
# Review: proof-ledger/REVIEW-17e495c.md. Purely additive (+5673 / -2 bundle tails); Verify +0; no program module / pin /
# emitter touched (ELF unchanged by construction, core 115168 B / 5fcad54f). Checker before = after: 19 same, 0 changed,
# 0 missing-unreviewed, 212 ok, 529 WEAKER. No row changes, nothing re-pinned.
# Strict restore checked and refused: TypedLiveRefresh.dispatch_refreshLeg_active_exists (universal Op 10 liveness; new NV is
# one fixture via op10_refreshLeg_constructive, which needs posPnl = 0); TypedMode4BothImOp11.{dispatch_op11_bothIm,
# handleTrade_bothIm}, TypedMode4BothImDispatch.handleTradeWithMatcher_bothIm, TypedTradeWire3.handleTradeWithMatcher_h2b_im_enforced
# (no IM conjunct in TradeAuthSolvencyAndFrame / TradeWithMatcherAuthSolvencyAndFrame); TypedCoreExactRules.
# {handleTradeWithMatcher_binds_limit_and_buy, applyExecSpread_clamp_band} (no limitPrice / execPrice clamp conjunct);
# TypedTradeWire3.handleTradeWithMatcher_pres (w.Inv step; new: 5-bucket sum + pflTotalsExact only);
# TypedResolveFrontedDebt.compiled_settleAndRefreshLeg_preserves_debt (Op 10 promise states no settlement).
# Also refused: TypedCoreExactRules.{handleTrade_open_arm_spread_band, tradeCore_mode0_spread_band}, TypedTradeWire3.tradeDispatch_spec
# (no clamp / IM conjunct); TypedBufferShortfallAccounting.{CounterTrade.compiled_trade_counter_frame, CounterTrade.matcher_counter_frame,
# compiled_matcher_first_counter_frame, compiled_refreshLeg_counter_frame} (buffer / cumBadDebtPaid not in mktRulesFrozen);
# TypedCoreNiTrade.tradeWithMatcher_preserves_flat_nondelegated PARTIAL (new promise adds Live; its frame excludes dex / market
# keys and exports no dex / market magic, so a flat portfolio key cannot be shown outside them from the statements).
# Core opcode coverage 20 / 21 (Op 12 missing, 41 promises); DSL-compiled 2 / 21.

# ---------------- 17e495c..a8aa05c (dsl-vault H1, a033f48 + a8aa05c): deployed Core Ops 6 / 8 / 24 compiled from
# Impl.Cash raw Query.CpiUpdate2 + SplTransferCall handlers (VaultOps.handleDeposit* := runVault7 Impl.*Handler, definitional,
# no unroll_handler); hand-written handlers deleted ----------------
# Review: proof-ledger/REVIEW-a8aa05c.md. Core ELF pin 115168 B / 5fcad54f.. -> 115280 B / f0449db0.. (TypedCertifiedCore +
# TypedCertifiedIndex, consistent; other 11 ELFs unchanged); lean-svm pin a35d0e9 unchanged. Core/Audit byte-identical.
# Checker before re-pin: 19 same, 5 changed, 32 missing-unreviewed, 182 ok, 522 WEAKER. All 37 stale rows trace to 24 pinned
# names whose statement text and section context are identical at both revs; the only reachable-definition changes are the
# Op 6 / 8 / 24 arm of Core.dispatch (handleDeposit{Collateral,Insurance,Buffer}, runVault7, Impl.{VaultSlot, DepositRead,
# pubkeyEq, checkOwnedMagicQuery, checkDexVaultAndMintQuery, depositSplCall, depositHandler, deposit*Handler}; Kernels
# checkDexVaultAndMint / checkTokenProg / MAX_LEGS leave the Op 6 closure) and, for the 3 certified_core_* rows,
# expectedElfSize / expectedSha256Hex. Single-fault behaviour identical (same checks, codes, CPI args); multi-fault only:
# checked adds now run before the TransferChecked CPI (writes-then-CPI), dead dex != state alias check added, dead
# requireNonDup x3 dropped. No sol_log_64 (CpiUpdate2.run emits no event). Verify statements purely additive.
# Verdicts carry over unchanged; re-pinned at a8aa05c. Strict restore checked and refused:
# TypedTokenOwnerPin.core_{deposit,depositInsurance,depositBuffer}_ownerPin: new public AbstractVaultSpecsCollateral.
# peel_depositHandler exports Authorization (token program, mint / vault owner = tok) for all 3 ops for ANY hCpi under
# AgaveTxBounds only (removes the aa0c6af funds / hPol / defaultCpi / VaultLive objection), but on serializeTxWithCpi at
# ACC_MEM_LO, not for any input / SvmState as at 1fe22d9 (PARTIAL). Core opcode coverage 20 / 21; DSL-compiled 5 / 21.
# Verify 60,767 -> 61,377 (+610 raw, +591 code). Checker after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER.

# ---------------- a8aa05c..68dc15a (dsl-op7): deployed Core Op 7 WithdrawCollateral compiled from Impl.Withdraw raw
# Query.CpiUpdate2 withdrawAction (fields projected from a VerifiedCpiHandler2 record with specs = [] / distinct = []) +
# PDA-signed SplTransferCall; the 8-leg freshness walk is the hand-written Kernels.checkAllLegsFreshLoop passed as the
# CpiUpdate2 `clock` argument (withdrawClock); hand-written body and the Op 7 mirror deleted ----------------
# Review: proof-ledger/REVIEW-68dc15a.md. Core ELF pin 115280 B / f0449db0.. -> 115280 B / e6438d27.. (same size, new sha;
# TypedCertifiedCore + TypedCertifiedIndex consistent; other 11 ELFs unchanged); lean-svm pin a35d0e9 unchanged.
# Core/Audit byte-identical. Checker before re-pin: 19 same, 5 changed, 31 missing-unreviewed, 183 ok, 522 WEAKER.
# All 36 stale rows trace to 23 pinned names whose statement text and section context are identical at both revs; the
# only reachable-definition changes are the Op 7 arm of Core.dispatch (handleWithdrawCollateral, Impl.{WithdrawRead,
# WithdrawSlot, checkTokenProgQuery, withdrawClock, withdrawCompute{,Run,Spec}, withdrawTransferCall,
# withdrawCollateralHandler, withdrawAction}; Kernels.checkDexVaultAndMint leaves the Op 7 closure) and, for the 3
# certified_core_* rows, expectedSha256Hex. Single-fault AND multi-fault reject order identical (same checks, order, codes,
# PDA seeds [TAG_DEX_VAULT, dex, bump], CPI args); the freshness loop only reads, so hoisting the header / dex word reads
# before it is equivalent. Only internal: the 3 underflow checks now precede all 3 writes, dead requireNonDup x3 dropped,
# dead checkedSub64 after the amount <= capital require. No sol_log_64. Public Verify / Core statements: only additions
# (withdrawAction_bounded, withdrawAction_read_eval_ok_iff, withdrawCompute_eval_ok_iff) and the obsolete-by-construction
# Core.Proofs.withdrawCollateral_handler_refines_dispatch deleted (unpinned). Verdicts carry over unchanged; re-pinned at
# 68dc15a. Strict restore checked and refused: TypedTokenOwnerPin.core_withdraw_ownerPin (withdrawAction_read_eval_ok_iff
# exports tok in {SPL, T22} and mint / vault owner = tok, but on Query.Inputs only; handleWithdrawCollateral_complete's
# Authorization is unchanged and covers serializeTxWithCpi at ACC_MEM_LO, not any input / SvmState as at 1fe22d9: PARTIAL).
# Core opcode coverage 20 / 21; DSL-compiled 6 / 21. Verify 61,377 -> 62,207 (+830 raw, +821 code).
# Checker after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER.

# ---------------- 68dc15a..33d2566 (p6-vault, 3 commits; 33d2566 "Closes #248"): PercolatorVault promises in new
# Percolator/Vault/{Audit,Proofs,Abi} + AUDIT.md, stated over the unchanged hand-written PercolatorVault.dispatch (no
# Vault/Impl, no DSL); purely additive (+11,275 lines, only Percolator.lean touched outside Vault/) ----------------
# Review: proof-ledger/REVIEW-33d2566.md. No ELF / pin / Verify / Core change (vault 72,992 B / 0030eca5.. unchanged).
# Checker before and after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER (nothing stale; re-pinned only
# to move the pin rev). Strict restore checked and refused: TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_
# witness (W1 DelayedExitOpenLegWithRefreshNV adds a real request + RefreshLeg prefix and pays 105,000 via linked Core,
# but drops the bucket-solvency sums pre / post, pending -> 0 and FiveImGateWords: PARTIAL); TypedVaultAuditSpecs.
# op7_full_preconditions_and_ungriefability (RequestVaultAmmExitGuardAndIsolation adds LocalTxSetup = distinct keys:
# PARTIAL); TypedVaultAmmRewards.compiled_pv_{cancelWithdraw_resets_start_slot,requestWithdraw_locks_timer_and_cap}
# (Cancel / RequestWithdrawBooksAndAuth add LocalTxSetup + VaultLive: PARTIAL); TypedVaultWithdrawFull.
# handleWithdrawVault_{full,open_lp}_exists, TypedVaultQueueStory.compiled_lp_a_exit_liveness (forall-forward; the new
# Audit has no forall-forward Op 3 / 9 / 2 promise, only point witnesses W1-W5). Verdicts carry over unchanged.

# ---------------- 33d2566..a759fa0 (pin lean-svm a35d0e9 -> 66fe2cb, "adapt API compat") ----------------
# Review: proof-ledger/REVIEW-a759fa0.md. 22 replacement names went stale (35 rows: 5 changed + 30 missing): every one is
# statement-identical and section-context-identical; the only reachable-definition change is SimpleOps.handleStartWindDown /
# handleSetPortfolioMatcher (local `unroll_handler` elab + slot2 / slot3 deleted, now lean-svm DslEvent `unroll_handler [..]`,
# still `verifiedBody _ (proof : unrolled = Impl.*.run ..)` on the unchanged Impl term; slot2 / slot3 bodies identical).
# Upstream reached-declaration text check a35d0e9 -> 66fe2cb (today 2,426 / plink 907 / MIN 609 svm decls): only elfReadLE
# (private -> public) and syscallOfHash (proved = find? . hash) changed, 8 names moved CertifiedProgramAuto -> ExecutionContract
# with export aliases. Re-pinned for fingerprints only; verdicts unchanged. Not ledger-pinned but reviewed: the Token-2022
# commit / exact_delta theorems gained hDistinct (b.key src != b.key dst): the excluded case was vacuous under the old callee
# model (apart check), and is derivable from nd + src != dst (TxSlotBundle.key_ne); zero fee is derived (transferFee_zero_of_checks), not assumed.
# Checker after: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER.

# ---------------- a759fa0..91efa2f (Core-Audit-Slim: e937316 H1 DeclEvent.silent Ops 14/22 + dsl_entry Op 14 + Core/Audit
# slim; 30a3e3e H2 pubkeyEq4 + hDistinct derivation + Core ELF 115,136 B 7175df5d + Core/AUDIT.md; 91efa2f AUDIT.md notes) ----------------
# Review: proof-ledger/REVIEW-91efa2f.md. 24 replacement names went stale (37 rows: 5 changed + 32 missing): all 24 are
# statement-identical and section-context-identical; the only reachable-definition changes are Impl.{startWindDown,
# clearMatcher,bindMatcher}Handler (VerifiedHandler -> DslEvent.VerifiedHandlerEv, `event := 0,0,0,0,0` dropped = silent:
# the trailing sol_log_64(0,0,0,0,0) is gone; writes / reads / guards identical), SimpleOps.handleStartWindDown (unpack1 +
# unroll_handler -> dsl_entry; parsePrefixFlat proved = parsePrefixStrict upstream), Impl.checkDexVaultAndMintQuery
# (local pubkeyEq -> DslArith.pubkeyEq4, same body word for word; pubkeyEq deleted) and, for the 3 certified_core_* rows,
# expectedElfSize / expectedSha256Hex (115,280 e6438d27 -> 115,136 7175df5d). Re-pinned for fingerprints only; verdicts
# unchanged. Strict restore checked and refused: TypedTokenOwnerPin.core_{deposit,depositInsurance,withdraw}_ownerPin (the
# slimmed Deposit{Collateral,Insurance} / WithdrawCollateral promises now carry vaultCustody = tok in {SPL, T22} + mint / vault
# owner = tok, but only for serialized chain txs under LocalTxSetup + VaultLive + pid != T22, not for any input / SvmState
# as at 1fe22d9: PARTIAL). Core/Audit (not ledger rows): 41 promises + 41 NVs, same names, none deleted; Ops 6/7/8 gain
# custody (+ vaultFrame4 on 6/8), Op 14 gains RefinesEv; SetMatcherOwnerOnly's two explicit frame conjuncts (old
# Audit/Core.lean:63, :73) are dropped and only implied by the new RefinesEv conjuncts (Outcome/commit, + Live): moved, not
# weakened, but no longer stated (review section 1).
# Checker after (at 91efa2f): 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER (= a759fa0).

# ---------------- 461d829..6077f2b (p6-gov: 2ddf440 Ops 5 / 10 -> #128 DSL (dsl_entry finalizeProposalHandler /
# vetoProposalHandler) + Governance/{Impl,Audit,Abi}; ca79815 Proofs + AUDIT.md + governance ELF 24,912 3fafe120 ->
# 26,704 327b50f7; 6077f2b AUDIT.md wording) ----------------
# Review: proof-ledger/REVIEW-6077f2b.md. 2 rows went stale: (1) TypedGovernanceSpecs.gov_participation_risk_free (FOUND,
# moved to AbstractGovernanceSpecs): statement text identical (md5 of the theorem header equal at 461d829 / 6077f2b); the
# only reachable-definition changes are handleFinalizeProposal (hand-written SolanaM -> dsl_entry of the DSL handler) and its
# new helpers (FinalizeRead, finalizeProposalHandler, propWritableSpec, realmReadSpec, mintMinSpec, patchPassedWord0;
# finalizeEndSlot no longer reached). Finalized / CpiHandlerFree / the 41-byte stack bound are unchanged and re-proved over
# the new body (AbstractGovernanceSpecs +575: writeU64_patchPassedWord0_eq_writeU8 etc.), so the promise is the same
# statement about the deployed handler: EQUIVALENT. (2) TypedCertifiedGovernanceModule.entry_ok_iff -> certified_
# governanceModule_lock_sound: statement text identical, only dispatch (Ops 5 / 10) and expectedElfSize / expectedSha256Hex
# moved: re-pinned, verdict unchanged. Strict restore checked and refused for every S13 governance WEAKER row: the new
# Audit has no ledger over Lock / Unlock (EscrowLedgerPreservedAcrossLocalOps covers only Ops 5 / 10, which never write an
# escrow or the vault), no frame on `passed` for Ops 3 / 4 / 9 (veto_is_terminal / proposal_passed_authorized stay trace-
# level WEAKER), no owner-mismatch reject (Op 2 promise covers `owner not a signer` only, not escrow.owner != signer) and
# no forall-forward Unlock (Verify gov_unlock_step exists but is not in the Audit and predates this range).
add("TypedGovernanceSpecs.gov_participation_risk_free", ["AbstractGovernanceSpecs.gov_participation_risk_free"], "EQUIVALENT",
    "461d829..6077f2b re-pin (p6-gov: Op 5 now dsl_entry finalizeProposalHandler; stmt identical, moved TypedGovernanceSpecs -> "
    "AbstractGovernanceSpecs; only reached-def changes = handleFinalizeProposal + its DSL helpers, re-proved: EQUIVALENT)")
# Checker before (at 6077f2b): 18 same, 1 changed, 1 missing-unreviewed, 211 ok, 529 WEAKER; after: 18 same, 0 changed,
# 0 missing-unreviewed, 213 ok, 529 WEAKER (gov_participation_risk_free moves from same to a reviewed EQUIVALENT row).

# ---------------- 6077f2b..41b111c (p6-ins: 78f1b16 Insurance/Audit Half 1; 8bcaf2f PROGRAM CHANGE #252: depositNav
# requires insFronted == 0 for kind 0 (PErr.nonzeroState 119, replaces the fronted <= maxF / 103 cap) and depositMintShares
# loses the half-amount branch; 66ae3d2..41b111c Audit/InsuranceCpi + Proofs + AUDIT.md + insurance ELF 29,352 d7bb33e1 ->
# 28,672 c4d66534) ----------------
# Review: proof-ledger/REVIEW-41b111c.md. 30 replacement names went stale (34 rows: 8 changed + 26 missing): all 30 are
# statement-identical and section-context-identical (stalediff 6077f2b vs 41b111c); the only reachable-definition changes are
# InsuranceModule.depositNav / depositMintShares (BPS_DEN and satAdd64 no longer reached from the deposit path) and, for
# withdraw_zero_checked, withdraw_cpi_checked and certified_insuranceModule_withdraw_sound, expectedElfSize / expectedSha256Hex. The Verify edits (AbstractInsuranceSpecs
# +/-90) are inside private depositNavOfRun / mintOfRun (gain a `fronted = 0` conjunct, internal) and proof bodies; the private
# withdrawalKRun statement behind compiled_withdraw_* is byte-identical (67 lines) and handleWithdrawK is unchanged. The
# re-pinned theorems state the same facts about the new deposit handler, whose accept set is a subset of the old (only
# insFronted > 0 deposits now reject), so backward rows stay true as stated and forward rows (withdraw / request / cancel /
# close) reach depositNav only through dispatch: re-pinned, verdicts unchanged. Strict restore checked and refused for the
# insurance WEAKER rows (insModule_deposit_fresh_receipt_requires_signer, insModule_withdraw_share_burn, compiled_deposit_
# min_shares_floor, ins_cancel_effect, insRequest_receipt_ni, ...): the new Insurance/Audit promises hold only for serialized
# chain txs under LocalTxSetup + InsLive, not for any input / SvmState, and Withdraw states books only when payout = 0: PARTIAL.
# Checker before (at 41b111c): 18 same, 8 changed, 26 missing-unreviewed, 186 ok, 522 WEAKER; after: 18 same, 0 changed,
# 0 missing-unreviewed, 213 ok, 529 WEAKER (= 6077f2b).

# ---------------- 0bbaffa..9164c2e (Core-DSL-Cranks: 8745a04 H1 Ops 9 / 21 / 25 -> shared Impl.payoutHandler raw
# Query.CpiUpdate2 + PDA SplTransferCall (Impl/VaultPayoutsDsl.lean; handle* := runVault7 / runReward7); 6319cf4 H2 Proofs /
# Verify re-proofs + Core ELF 115,136 7175df5d -> 115,184 72d6df20; 9164c2e AUDIT.md notes) ----------------
# Review: proof-ledger/REVIEW-9164c2e.md. 23 replacement names went stale (37 rows: 5 changed + 32 missing): all 23 are
# statement-identical and section-context-identical (proof_ledger index 0bbaffa vs 9164c2e); the only reachable-definition
# changes are VaultOps.handle{WithdrawInsurance,WithdrawBuffer,ClaimReward} (hand-written SolanaM -> runVault7 / runReward7
# of Impl.payoutHandler; new PayoutRead / payoutSplCall / payoutHandler / *Handler / runReward7), PromiseCoreDebitFwd.draw
# (now runVault7 payoutHandler; insurance_draw / buffer_draw stay rfl) and, for the 3 certified_core_* rows,
# expectedElfSize / expectedSha256Hex. No public theorem statement changed in any touched file (only private helpers added /
# removed); Core/Audit BufferAndIns is docstring-only. Behaviour: Ops 9 / 25 identical incl. multi-fault (the nonzero-auth
# check now tests the signer key instead of the market field; conjoined with field = key it is the same predicate, same 102);
# Op 21 single-fault identical, but its auth checks (102) now precede custody (120 / 112 / 113) and the dest != vault check
# (109): multi-fault code order changes only. Re-pinned for fingerprints only; verdicts unchanged. Strict restore checked and
# refused: TypedTokenOwnerPin.core_{withdrawInsurance,withdrawBuffer,claimReward}_ownerPin (payoutHandler_eval_ok_iff exports
# tok in {SPL, T22} + mint / vault owner = tok, but on Query.Inputs only; the Audit promises carry vaultCustody only under
# LocalTxSetup + VaultLive + pid != T22, not for any input / SvmState as at 1fe22d9: PARTIAL).
# Checker before (at 9164c2e): 18 same, 5 changed, 32 missing-unreviewed, 183 ok, 522 WEAKER; after: 18 same, 0 changed,
# 0 missing-unreviewed, 213 ok, 529 WEAKER (= 41b111c).

# ---------------- 9164c2e..ee27982 (Core-DSL-Op11: Op 10 RefreshLeg / Op 11 Trade headers on #128 DSL, kernels unchanged;
# Core ELF 115,184 72d6df20 -> 117,776 63341efe) ----------------
# Review: proof-ledger/REVIEW-ee27982.md. 22 replacement names went stale (35 rows: 5 changed + 30 missing); all 22 are
# statement-identical and section-context-identical (proof_ledger index 9164c2e vs ee27982, checked by script); only
# reachable definitions moved (handleRefreshLeg / handleTrade now the DSL header + unchanged kernels, plus ELF size / sha for
# certified_core_*). Re-pinned for fingerprints only; verdicts unchanged. Strict restores refused: no trade / refresh row
# (new Op 10 / 11 promises are backward, mode 0 only, header-only IM; the clamp-band candidate needs 16 B stack room vs 8:
# weaker premise, refused).

# ---------------- ee27982..2b8dbc6 (+ 2b8dbc6..76156de, no Core change) (Core-DSL-Op12: Op 12 Liquidate header on #128 DSL (withPrefixFlat 7 + liqStateQuery /
# liqCustodyQuery), body = the old handleLiquidate text verbatim; c2bc8cd #258 bridge fix + Core ELF re-pin 118,344 a505c801) ----------------
# Review: proof-ledger/REVIEW-2b8dbc6.md. 23 replacement names went stale (36 rows: 5 changed + 31 missing); all 23 are
# statement-identical and section-context-identical (proof_ledger index ee27982 vs 2b8dbc6, checked by script); the only
# reachable definitions that moved are the Op 12 handler (handleLiquidate := Impl.handleLiquidateDsl + its Query / unpack
# helpers; checkDexVaultAndMint / checkDexMarketPortfolio no longer reached) and, for the 3 certified_core_* rows,
# expectedElfSize / expectedSha256Hex. Re-pinned for fingerprints only; verdicts unchanged. Strict restores refused for all
# 37 S05 liquidation rows: the new Audit/LiquidateDsl promises are backward over runCore under LocalTxSetup + VaultLive and
# state no health gate / freshness / mode-0 zero fee / exact mode-0 effects / no-loop refusals / multi-leg; no new theorem
# is statement-identical to any S05 row (scripted: 37 name-stripped baseline statements vs 121 new theorems: 0 hits;
# handleLiquidate_partial_post_healthy vs the Mode 1 remainder clause: different
# binders, post-state cachedMm instead of PartialLiqPost).
# Checker before (at 2b8dbc6 and 76156de): 18 same, 5 changed, 31 missing-unreviewed, 184 ok, 522 WEAKER; after (pinned at
# 76156de, which adds only Incentives / Oracles / Governance #255 / Matchers, no Core or pin change): 18 same, 0 changed, 0
# missing-unreviewed, 213 ok, 529 WEAKER (= ee27982). No PROGRAM SOURCE change outside Op 12 (Core ELF 118,344 a505c801,
# our strict build of de9dd95 = pin).

# ---------------- 76156de..7209c37 (#231 refactor 8c8b9dc..ebce591 + 0849e22 README + Core-Ledger 9c54f5f..7209c37: C13
# CoreBucketVaultLedger, C14 PflMarginHeaderLedger + NVs, Op 22 frame re-stated) ----------------
# Review: proof-ledger/REVIEW-7209c37.md. Checker at 7209c37 BEFORE re-pin: 18 same, 0 changed, 0 missing-unreviewed,
# 213 ok, 529 WEAKER (nothing stale). Re-pinned at 7209c37: every row's fingerprint columns are byte-identical to the
# 76156de pins (cmp of cols 1-4), only reviewed_at moves. #231 is proof-only (Verify premise re-bundling into CoreTxCtx /
# Tok22Ctx = the same AgaveTxBounds + w.Inv + ExistingFunded / nd + funded + slots + tok22 + ne22 premises; 0 public decls
# gone; scripts/DispatchStatements adds a folded-pin check); no program source, ELF pin or lean-svm pin change in range.
# Strict restores: NONE. Scripted name-stripped match of all 529 WEAKER baseline statements vs the 349 public theorems in
# Core/Proofs/{Ledger*,Core,WithdrawNV} + the 12 #231 files: 0 hits. Refused by reading (the S07 / S10 trace-solvency candidates):
#   TypedMarketSumsTrace.programAgaveTrace_preserves_fullInv: baseline = AgaveTrace (foreign-program steps + any
#     CpiPolicyAgave handler) and TypedChainFullInvAt (market sums); C13 = single runCore step (defaultCpiHandler, so a
#     successful Op 23 is only a local projection that does not re-establish coreChainLedgerInv) over CustodyInv.
#   TypedMultiDexUnscopedExit.multiDex_portfolio_le_vault_from_genesis: per-portfolio capital + lockedMm <= SPL over a
#     multi-DEX history; C13 bounds the bucket total of one DEX, has no per-portfolio clause and no multi-DEX history.
#   TypedGenesisNonFlatExits.op7_withdraw_open_multiLeg_from_genesis: forward existence; nothing in range proves it.
#   TypedPnlSolvent.typed{,_chain}_bounty_not_claimable_maxFront5000: PnL / insurance-NAV bounds, not a ledger claim.
# C14 does not restore the withdraw-IM rows: Audit/Withdraw.lean is unchanged and its P6 still assumes
# sumOpenCachedIm <= totalIm (no Audit bridge from pflTotalsExact).

# ---------------- 7209c37..a989425 (4f4f8ea..47ccb3a Vault #253 / Insurance #247, reviewed in REVIEW-47ccb3a.md;
# 0ac3b0a #261 build fix; 02408ac..a989425 Core-DSL-Op23: Op 23 dispatched to Impl.tradeWithMatcherEntry, Core ELF
# 118,344 a505c801 -> 118,432 8f8b9266) ----------------
# Review: proof-ledger/REVIEW-a989425.md. Checker BEFORE re-pin: at 0ac3b0a 18 same, 0 changed, 8 missing-unreviewed,
# 212 ok, 522 WEAKER; at a989425 18 same, 5 changed, 31 missing-unreviewed, 184 ok, 522 WEAKER. Every stale pinned name was
# compared 7209c37 vs a989425 by script (statement + section context + transitive defs, moved names resolved by
# pl.lookup): 27 are statement- AND context-identical, and their changed reachable defs are only dispatch /
# LiveOp.handler (Op 23 -> Impl.tradeWithMatcherEntry + its Dsl helpers; MAGIC_MRET newly reachable, text unchanged),
# expectedElfSize / expectedSha256Hex (certified_core_*), vEntry (private abbrev -> abbrev, same body). Re-pinned as is.
# Not identical, reviewed by reading (re-pinned with the verdicts below):
#   PromiseVaultPayFwd.delayed_{,full_}settlement_of_ledger: + `∀ cRef, CoreRefreshTrace P receipt next cRef →`, run at
#     cRef; the trace has `refl`, so cRef := next gives the old statement: STRONGER (REVIEW-47ccb3a.md).
#   PromiseCoreLiqAndAdl.healthy_position_immune_to_liquidation (premise) and compiled_liquidate_passes_guard (∃) and
#     PromiseCoreBackwardSafety.handleLiquidate_partial_second_errors_of_post (pinned as the moved match of
#     TypedLiqNoLoop.*): only `Selected mkt victim pre i` -> `Selected mkt victim parsed pre i` (marketId read at parsed).
#     The Op 12 DSL handler (c2bc8cd) reads marketId at parsed; getClockSlot = stackAlloc 40 + sysGetClock into that
#     stack buffer + loadU64, so parsed and pre differ only below STACK_MEM_HI, and an unpacked market's data lies above
#     ACC_MEM_LO (getClockSlot_foot: SymFrame (fun _ => False) + StackStep 40): on serialized txs both forms select the
#     same leg; in general the statement follows the handler's own read. Not weakened (old form sorryAx at 76156de, #261);
#     the 1fe22d9 mapping (LiqSettled prefix, mid = the handler's read) is unchanged. Extra delayed_* tdeps
#     (WithdrawRead / withdrawCompute*) were a short-name collision in the review script (hash sets identical).
# Vault rows per REVIEW-47ccb3a.md section 3 (none restorable; WEAKER, reasons rewritten); S01 insurance rows unchanged
# (CoreAccepts is satisfiable only by the packet stub). No Op 23 row is restored: the new Op 23 conjuncts (quote bound,
# last-mode-0 IM) are backward and do not tie the books to the quote. After (pinned at a989425; origin/main d622565 =
# Incentives #260 only, same pins): 18 same, 0 changed, 0 missing-unreviewed, 213 ok, 529 WEAKER (= 7209c37).
# Statically checked only; holds if a strict build of a989425 is green (ask main; #261 was a static-ok sorryAx).
_EXITFWD = "Percolator.Vault.Proofs.ExitFwd.withdrawVaultSettles_proved"
_SETTLEFWD = "Percolator.Vault.Proofs.SettleFwd.settleMaturedWithdrawSettles_proved"
_P47 = ("REVIEW-47ccb3a.md (4f4f8ea..47ccb3a, Vault #253): Vault/CrossAudit WithdrawVaultSettles (Op 3) and "
        "SettleMaturedWithdrawSettles (Op 9) are forall pre-state forward promises over the real PercolatorVault.dispatch "
        "linked to the real Core.dispatch + SPL, paying exactly auditWithdrawPayout = min(floor(burn*(cap+lockedMm)/S), "
        "floor(burn*exitCap/pending)) (delay > 0) / min(live, exitCap) (Op 9), queue cleared at burn = pending, Core / SPL "
        "effects + frame; W6 (full burn, open leg, matured) and W7 (Op 9) instantiate them; delayed_{,full_}settlement_"
        "of_ledger now quantify over CoreRefreshTrace (refl => stronger, no longer vacuous). Stronger than 1fe22d9: real "
        "Core instead of the PayContractTrail premise, Core / SPL effects stated. Still WEAKER: LocalTxSetup (no aliasing; "
        "REVIEW-33d2566 refusal standard), classic SPL only (splTokenProgId hard-coded, any tokProg at 1fe22d9), every "
        "account <= 1856 B, chain-level not handler / SvmState; the open-leg ledger form is unwitnessed; _checked is "
        "concrete full burn only; the #59 gate is a premise, not a reject promise.")
for _old in ["TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
             "TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
             "TypedEntrypointDispatch.vault_withdraw_delayed_exists",
             "TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
             "TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
             "TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _n + [_EXITFWD, _SETTLEFWD], "WEAKER", _P47 + " || prior: " + _v + ": " + _r[:400])
_o, _n, _v, _r = [r for r in R if r[0] == V + "TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists"][-1]
add("TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists", _n, "WEAKER",
    _P47 + " The certified row still has no forall ELF-level form from audit facts (the _checked variant needs art + obs)."
    + " || prior: " + _v + ": " + _r[:400])
for _old, _arm in [("TypedVaultWithdrawFull.handleWithdrawVault_full_exists", "isFull (full burn)"),
                   ("TypedVaultWithdrawFull.handleWithdrawVault_open_lp_exists", "openPfl (1..8 open markets)")]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _n + [_EXITFWD], _v,
        "REVIEW-47ccb3a.md: first Audit counterpart = withdrawVaultSettles_proved, " + _arm + " arm, with the #59 gate "
        "(totalIm <= (cap - pay + lockedMm)/5) as a premise; real Core + stated Core / SPL effects are stronger than the "
        "1fe22d9 PayContractTrail form, but LocalTxSetup / classic SPL only / <= 1856 B keep it WEAKER || prior: " + _r[:400])
_LIQ = ("0ac3b0a (#261): Selected now reads marketId at parsed (as the Op 12 DSL handler does since c2bc8cd); getClockSlot "
        "only writes its 40-byte stack buffer (getClockSlot_foot), so on serialized txs parsed / pre agree on market data "
        "and the selected leg is the same: not weakened vs the 7209c37 statement (which was sorryAx at 76156de). Holds if a strict build of a989425 is green. ")
for _old in ["TypedCoreExactRules.handleLiquidate_rejects_healthy_victim", "TypedLiqNoLoop.handleLiquidate_partial_second_errors_of_post"]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _n, _v, _LIQ + "|| prior: " + _r[:600])

# ---------------- a989425..4289bb8 (d622565 Incentives #260, reviewed in REVIEW-d622565.md; e2f19ca..4289bb8
# Core-DSL-Simple2: Ops 5 / 16 / 19 bodies on the #128 DSL, Audit RefinesEv / RefinesNEv / RefinesClose; Core ELF
# 118,432 8f8b9266 -> 122,544 b5c0edf9) ----------------
# Review: proof-ledger/REVIEW-4289bb8.md. Checker BEFORE re-pin at 4289bb8: 18 same, 5 changed, 34 missing-unreviewed,
# 183 ok, 520 WEAKER. All 35 stale pins compared a989425 vs 4289bb8 by script: statement AND section context
# identical for all 35; the changed reachable defs are only handleInitPortfolio / handleResolveMarket / handleCloseAccount
# (now unroll of Impl.initPortfolioHandler / resolveMarketHandler / closeAccountHandler + their SimpleOpsDsl helpers),
# checkAllLegsFlatLoop / checkFreshAccount / legPtrAt no longer reached, expectedElfSize / expectedSha256Hex. Re-pinned
# as is. Strict restores: NONE (scripted name-stripped match, 529 WEAKER baseline statements vs the 18 new / changed
# public theorems: 0 hits). closeAccount_dispatch_guards is LocalTxSetup (Nodup metas) where the baseline
# handleCloseAccount_guard_spec is AgaveTxBounds (dest may dup authority) + WritesWithin frame: not a restore.
_PH = "a989425..4289bb8 re-review (REVIEW-4289bb8.md): "
_last = {r[0]: r for r in R}
for _o, _n, _v, _r in [r for r in _last.values() if r[2] == "WEAKER" and "16 totalPosPnl=0" in r[3]]:
    add(_o, _n, _v,
        _PH + "story S09 wind-down / outage exits: NOT restored. New: Op 16 (both arms, incl. totalPosPnl = 0 dust / orphan sweep) and Op 19 (portfolio and "
        "market close) have forall iff refinements of real dispatch to the Impl DSL models (RefinesNEv / RefinesClose: "
        "success <-> Enabled, accounts = commit incl. reaping), under LocalTxSetup (Nodup metas, so dest = authority is "
        "outside) and with no new witness (Audit NVs and Verify resolveMarket_witness / closeAccount_witness are still the "
        "totPnl != 0 arm and a portfolio close). The composed "
        "drain / resolve / claim, Ops 10 / 13 / 17 and outage exits are untouched. Still WEAKER || " + _r[:600])

# ---------------- 4289bb8..b524fb4 (1088277 Core DSL Wave 4 + b524fb4 Core-DSL-Admin: Ops 0 / 2 / 4 / 13 / 17 on the
# #128 DSL, Audit + RefinesEv for Op 4 only; Core ELF 122,544 b5c0edf9 -> 128,640 23910543) ----------------
# Review: proof-ledger/REVIEW-b524fb4.md. Checker BEFORE re-pin at b524fb4: 18 same, 5 changed, 35 missing-unreviewed,
# 182 ok, 520 WEAKER. All 31 stale pinned names (28 by full name + 3 MOVED-resolved old names: op10_refreshLeg_constructive,
# token2022_step / trace_preserves_globalInv) compared 4289bb8 vs b524fb4 by script: 29 statement AND section context
# identical (changed reachable defs: handleInitDex / handleCreateMarket / handleUpdateOracle / handleClearDeadLeg /
# handleClaimResolved -> unroll of the new Impl AdminOpsDsl / InitOpsDsl handlers + their helpers; applySidePay /
# winnerGainK / oraclePremium / checkFreshAccount / checkFundingCfg / checkSysProg no longer reached; expectedElf*).
# op17_claimResolved_constructive: context identical, statement identical after the unused binder rename win -> _win
# (script-checked): re-pinned as is. handleClearDeadLeg_spec: NOT identical, reviewed by reading (below). Strict
# restores: NONE (scripted name-stripped match, WEAKER baseline statements vs the new / changed public theorems).
_CDL = ("4289bb8..b524fb4 re-review (REVIEW-b524fb4.md): the decomposition handleClearDeadLeg_spec no longer exposes "
        "side != FLAT, 0 < raw, Leg.set_side FLAT, Leg.set_rawBasis 0, sub_activeLegs and count + 1 = activeLegs: the close is "
        "now one opaque Impl.clearDeadLegCloseHandler.run. The story (target leg flattened, activeLegs - 1 at a checked "
        "subtraction) is carried by ClearDeadLegDslSpec.clearDeadLegClose_ctx (handler run + the hand findLegLoop slot -> "
        "L with side := FLAT, rawBasis := 0; activeLegs := activeLegs - 1 with 1 <= activeLegs) and by the unchanged Audit "
        "promise ClearDeadLegSettlesAndClears (pre: leg active, side != FLAT, 0 < rawBasis; post: l1 FLAT / 0, "
        "clearDeadLegMktStep: 1 <= activeLegs, activeLegs - 1). Equal content, split over 3 theorems, but with premises the old "
        "decomposition did not have: clearDeadLegClose_ctx needs Frame / Ctx / StackRoom and the findLegLoop slot fact, the Audit "
        "promise LocalTxSetup + Live; the tx-level callers discharge them (Core/Proofs/WindDown.lean:1594, "
        "PromiseCoreWaveHandlersTrade.lean:1479). ")
for _o, _n, _v, _r in [r for r in {r[0]: r for r in R}.values() if r[0] == V + "TypedTradeAndLiqSpecs.handleClearDeadLeg_spec"]:
    add(_o, ["AbstractTradeAndLiqSpecs.handleClearDeadLeg_spec", "ClearDeadLegDslSpec.clearDeadLegClose_ctx",
             "Percolator.Core.Proofs.clearDeadLegSettlesAndClears_proved"], _v, _CDL + "|| prior: " + _r[:600])

# ---------------- b524fb4..7cfca10 (d733df3: lean-svm pin 66fe2cb -> 92ef52f, PermanentDelegate rejected under allowKyc
# (lean-svm f76bafc), 170 B ATA proof generalization; a94775d: Reward 38,720 -> 38,768 recertified, Core pin left stale;
# 7cfca10: pin 8e28b46, Core 128,640 23910543 -> 128,688 d43c661b) ----------------
# Review: proof-ledger/REVIEW-7cfca10.md. Checker BEFORE re-pin at 7cfca10: 18 same, 3 changed, 0 missing-unreviewed,
# 210 ok, 529 WEAKER. Pins regenerated at 7cfca10 and diffed against the b524fb4 file: 5 moved.
# certified_core_{chain_step_preserves_globalInv, refines_dispatch_ok, refines_dispatch_err}: statement AND section context
# identical (script), changed reachable defs only expectedElfSize / expectedSha256Hex: re-pinned as is.
# token2022_{step,trace}_preserves_globalInv (MOVED-resolved to PromiseToken2022Trace, reviewed_fp only): statement AND
# context identical; Token2022Step.issuer `rule` and VaultKept moved from isInitToken2022Base165 to the lean-svm
# isInitToken2022Account (165 B, or >= 166 B != 355 with AccountType = Account at +165), and lean-svm 857f221 widened
# isCollateralTokenFor 2022 the same way, so Inv22 no longer pins the vault at 165 B. Reviewed by reading (below); still
# WEAKER. Strict restores: NONE (name-stripped match, 529 WEAKER baselines vs 23 new / changed decls: 0 hits).
# origin/main moved to e77ba0f during the review (Oracles #262 + #229 / #247 C13): not reviewed, not pinned here.
_T22 = ("b524fb4..7cfca10 re-review (REVIEW-7cfca10.md): statement and context identical; the Token-2022 vault predicate "
        "is now isInitToken2022Account (any initialized Token-2022 account: 165 B or >= 166 B != 355 with AccountType byte), "
        "not the 165 B base layout, in Inv22 (via lean-svm isCollateralTokenFor), VaultKept and the issuer rule. InitDex still "
        "allocates the vault at 165 B and no Core path reallocates it, so no user flow changes; still conditional on the "
        "undischarged Token2022HandlerPres (G11) and the IssuerRule model (PermanentDelegate now rejected at InitDex). ")
for _o, _n, _v, _r in [r for r in {r[0]: r for r in R}.values()
                       if r[0] in (V + "TypedToken2022Chain.token2022_step_preserves_globalInv",
                                   V + "TypedToken2022Chain.token2022_trace_preserves_globalInv")]:
    add(_o, _n, _v, _T22 + "|| prior: " + _r[:600])

# ---------------- 7cfca10..e9019d9 (e77ba0f #229 / C13 Genesis trace, b909050 #235, 06c79e6 compat, f253ceb README,
# e9019d9 Matchers P6: A2 OracleAmmQuoteContent, unified Op 23 callee contract, L3 sysvar + OCO books) ----------------
# Review: proof-ledger/REVIEW-e9019d9.md (e77ba0f graded in REVIEW-e77ba0f.md). Checker BEFORE re-pin at e9019d9:
# 18 same, 0 changed, 1 missing-unreviewed, 212 ok, 529 WEAKER (same at 06c79e6; e9019d9 touches Matchers/* + README only).
# The 1 stale pin: AbstractVaultSpecs.handleDepositCollateral_complete. Statement AND section context identical
# 7cfca10 vs e9019d9 (script); the only changed reachable def is PostGen (e77ba0f: + field tok22OwnerEq, owner of a
# Token-2022 src / dst stays splToken2022ProgId). PostGen sits in the CONCLUSION (VaultResult := PostGen ∧ ...), so a
# new conjunct: still STRONGER. Re-pinned as is. Strict restores: NONE (by reading; name-stripped script not re-run). Matchers rows below get reasons + pins to the
# new Audit promises (verdicts unchanged): the new content is stated over top-level runOracleAmm / runLimitMatcher
# (AgaveTxBounds + Live), not over the handler on an arbitrary (CPI-marshalled) state as the 1fe22d9 rows were, and
# MatcherCpiReturnOk (the only CPI-level export) carries header + (0, MAX] price + fill <= maxQty only.
_o, _n, _v, _r = [r for r in R if r[0] == V + "TypedVaultSpecs.handleDepositCollateral_complete"][-1]
add("TypedVaultSpecs.handleDepositCollateral_complete", _n, _v,
    "7cfca10..e9019d9 re-review (REVIEW-e9019d9.md): statement and section context identical; reachable PostGen gained "
    "tok22OwnerEq (e77ba0f, REVIEW-e77ba0f.md section 2), a conclusion conjunct via VaultResult: STRONGER kept || prior: " + _r[:600])
_MP = "Percolator.Matchers.Proofs."
_P6 = ("e9019d9 Matchers P6 re-review (REVIEW-e9019d9.md): NOT restored. ")
for _old, _pins, _why in [
    ("TypedCompanionStrengthened.oracleAmm_match_enforces_paused_allowed_and_caps",
     [_MP + "oracleAmmQuoteAuthRiskReturnAndFrame_proved", _MP + "oracleAmmQuoteBody_content_svm"],
     "Content now >= AmmRiskCaps + AmmFeedAccepted + AmmQuoteBounds (A2 OracleAmmQuoteContent: live leg, FeedFreshOk + "
     "decodeFeedQuote + conf, exact fill, mode != 1 band, reducing mode 1/4 + ADL gate, increasing paused / exit "
     "cooldown / maxInv / util / #59 IM cap, worst-of-two + confPad side). Scope narrower: A2 is over top-level "
     "runOracleAmm (AgaveTxBounds + Live); the handler-level oracleAmmQuoteBody_content_svm covers the body only, with "
     "pointer / stack premises, not handleOracleAmmQuote on any state, so it is not available inside Core's Op 23 CPI. "),
    ("TypedCompanionStrengthened.matcher_match_binds_allowed_and_notional_spread",
     [_MP + "matcherQuoteBoundsReturnAndFrame_proved"],
     "M3 PropQuoteLegBound adds 0 < execP and (sell or ask headroom) -> execP <= MAX_PRICE; still side + maxMove band "
     "only, no exact half-spread / batch-notional discount; top-level runMatcher scope. "),
    ("TypedCompanionStrengthened.tryFillOrderSlot_partial_stop_latches_triggered",
     [_MP + "limitFillCallerAuthReturnAndFrame_proved", _MP + "fillOrders_books_svm"],
     "L3 LimitFillLegBound: SL / TP / trailing slot with 0 < end-of-tx remainder has the triggered bit; book invariant: "
     "latch monotone. End-of-tx, top-level runLimitMatcher (handler form fillOrders_books_svm needs parse + bounds), "
     "not the per-call tryFillOrderSlot form on any state. "),
    ("TypedCompanionStrengthened.tryFillOrderSlot_latched_stop_fills_after_retrace",
     [_MP + "limitFillCallerAuthReturnAndFrame_proved"],
     "Baseline is forward (a latched stop fills after the mark retraces); L3 is backward only. "),
    ("TypedCompanionStrengthened.limitMatcher_oco_sync_reduces_sibling",
     [_MP + "limitFillCallerAuthReturnAndFrame_proved"],
     "L3 states OCO-inclusive conservation (remAfter + fills + oco = remBefore), sumOco <= sumFills and provenance (a "
     "decremented slot is the pre-tx ocoLink partner of a filled same-market slot); it does not state that the active "
     "partner IS reduced by min(fill, r) or deactivated on a covering fill (sumOco = 0 satisfies it). ")]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _n + _pins, _v, _P6 + _why + "|| prior: " + _r[:600])

# ---------------- e9019d9..31dc18b (#220 Stage 2 / #176 M10: companion non-CPI CoreRely footprints, linked
# Insurance Op 2 -> Core Op 9/25 -> SPL v1 in progAdm, DexMatch vNavZero -> vNavLe, Percolator/Audit/CrossProgramCustody)
# Review: proof-ledger/REVIEW-31dc18b.md. Checker BEFORE re-pin at 31dc18b: 18 same, 0 changed, 0 missing-unreviewed,
# 213 ok, 529 WEAKER (= e9019d9; nothing stale: no program / Core / Insurance / ledger-reachable def changed; the 5 changed
# defs DexMatch / CoreDexStep / CoreOpStep / progAdm / nonCoreContract reach no ledger row). Strict restores: NONE.
# Scripted name-stripped match: 529 WEAKER baseline statements vs the 67 new / changed public theorems in range: 0 hits.
# By reading (rows below re-reasoned + pinned, verdicts unchanged): the new Audit promise is a top-level, forward,
# single-tx Op 2 under InsWithdrawCorePreReady (LocalTxSetup, all accounts funded, classic SPL); the S01 rows are
# handler-on-any-state (backward, any CpiContract handler) or carry pending / exitCap / zero-payout / receipt-frame
# conjuncts or a request -> any trace -> withdraw shape that it does not state (precedent: e9019d9 Matchers rows).
# The 4 refinement rows need LP-holding / pool-NAV traces with deposit + Core + vault steps; progAdm still excludes
# Insurance Ops 0 / 1 and 25 other companion ops, and its Op 2 arm states only an existential bucket debit.
_X = "Percolator.Verify.PromiseCrossProgramAudit."
_S2 = "31dc18b #220 Stage 2 re-review (REVIEW-31dc18b.md): NOT restored. "
for _old, _pins, _why in [
    ("TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end", [_X + "insuranceWithdrawLinkedCoreCpiPreservesC13AndClaim_proved"],
     "New Audit promise covers only the final Op 2 tx from a matured receipt (pre-state facts); no request -> any trace "
     "-> withdraw, and its NV is an instant (delay 0) kind-0 pool. "),
    ("TypedInsWithdrawExists.handleWithdrawK_exists", [_X + "insuranceWithdrawLinkedCoreCpiPreservesC13AndClaim_proved"],
     "Real linked Core + exact dest credit now stated top-level, but WdConcl's pending / exitCap updates, zero-payout arm "
     "and receipt / footprint frame are not; scope moves from handler on any state to a LocalTxSetup top-level tx. "),
    ("TypedCorePoolNavComplete.compiled_insurance_withdraw_exact_share_burn", [_X + "insuranceWithdrawLinkedCoreCpiPreservesC13AndClaim_proved"],
     "Baseline is backward over every successful handler run with any CoreInsWithdrawCpiContract handler; the new "
     "promise is forward under InsWithdrawCorePreReady and does not imply it. "),
    ("TypedCorePoolNavComplete.compiled_buffer_withdraw_exact_share_burn", [_X + "insuranceWithdrawLinkedCoreCpiPreservesC13AndClaim_proved"],
     "As the insurance row: backward over any run vs forward under PreReady; no kind-1 NV. "),
    ("TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_settlement", [_X + "insuranceWithdrawLinkedCoreCpiPreservesC13AndClaim_proved"],
     "Baseline reads back any run's SPL deltas (EndToEndPoolHyps); the new promise states dest + pay only under PreReady "
     "and drops the vault debit conjunct (proved in _full, not in the Audit statement). "),
    ("TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace", [_X + "percolator6_multiProg_preserves_c13"],
     "6-prog trace preserves C13 / buckets only; no LP holding, no pool NAV trace, deposits not admitted. "),
    ("TypedBufferNavAndBounty.combinedBufTrace_refines_bufferTrace", [_X + "percolator6_multiProg_preserves_c13"],
     "No BufferTrace refinement; the Op 2 kind-1 arm is an existential totalBuffer debit. "),
    ("TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws", [_X + "percolator6_multiProg_preserves_c13"],
     "No per-op insurance / buffer step law on the tracked market; buckets only. "),
    ("TypedCorePoolNavComplete.compiled_core_and_pool_trace_nav", [_X + "percolator6_multiProg_preserves_c13"],
     "No InsPoolTrace / BufferTrace / NAV-per-share monotonicity; buckets only, deposits not admitted. ")]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _n + _pins, _v, _S2 + _why + "|| prior: " + _r[:600])

# ---------------- a3360a7..177abcb (#254 Reward bidder exit: forward Settle / Claim, RewardLedgerReachable,
# CrossAudit fee-funded Start). Review: proof-ledger/REVIEW-177abcb.md. Checker BEFORE re-pin at 177abcb: 18 same,
# 0 changed, 0 missing-unreviewed, 213 ok, 529 WEAKER (RewardModule / Core / Verify / manifest untouched; no ledger
# row's pinned def moved). Strict restores: NONE. Scripted name-stripped match: 529 WEAKER baseline statements vs
# the 169 new / changed public theorems in range: 0 hits (positive control 18 / 18 SAME). By reading against the
# 1fe22d9 defs (CompleteRewardDbStep / OpenRewardDbStep): the new promises add LocalTxSetup (Nodup metas), classic
# SPL non-native accounts (splIsNative = 0, so no wSOL), and RewardReachable has no donation / revert / foreign /
# other-cfg step; RewardLedger has no targetBacking / RewardDbCustody (old RewardDbInv / CompleteRewardDbInv). Verdicts
# unchanged; the S14 rows are re-reasoned and pinned to the new names.
_R = "Percolator.Reward.Proofs."
_S3 = "177abcb #254 re-review (REVIEW-177abcb.md): NOT restored. "
_NV = ("RewSplSrcReady / RewSplDstReady require splIsNative = 0 on escrow and sink, so the native wSOL dead-sink "
       "(burnMode 1's reason to exist, #147) is outside the promise and its NV. ")
_TR = ("RewardReachable (genesis / advanceSlot / any-cpi Start / Op 1-4 on this cfg under LocalTxSetup + 3 vault-alias "
       "exclusions) has no donation, revert, foreign-program or other-cfg step, and RewardLedger lacks the 1fe22d9 "
       "RewardDbInv.targetBacking (escrow >= active totalBids) and RewardDbCustody (PDA derived / off-curve, vault + escrow "
       "owner / delegate / closeAuth / initialized). ")
for _old, _pins, _why in [
    ("TypedRewardClaimTail.handleClaimQuote_exists", [_R + "claimQuoteForwardLiveness_proved"],
     "Forward chain-level claim with exact batchPayoutNat, reap, rent refund and frame, but adds LocalTxSetup and classic "
     "SPL non-native vault / dest readiness over the any-ValidSerializedInput SvmState baseline. "),
    ("TypedRewardClaimTail.claimTail_zero_succeeds", [_R + "claimQuoteForwardLiveness_proved"],
     "pay = 0 arm is the chain-level conjunct of the forward claim (dust, reap, frame) under LocalTxSetup; the tail-level "
     "any-state form is not stated. "),
    ("TypedRewardClaimTail.reward_claim_quote_liveness_and_solvency", [_R + "reachableClaimQuoteForwardLiveness_proved",
                                                                        _R + "rewardLedgerReachable_proved"],
     "Closest candidate: reachable compiled ledger supplies the budget premises (the baseline also took SPL / PDA inputs). "
     "Still adds LocalTxSetup and a non-native vault; the model Reach of the baseline admits steps RewardReachable lacks. " + _TR),
    ("TypedCertifiedRewardModule.certified_rewardModule_claim_payment_exists", [_R + "claimQuoteForwardLiveness_proved"],
     "Forward claim over RewardModule.dispatch, not the certified ELF entry (no TypedCertified bridge); LocalTxSetup added. "),
    ("TypedRewardBurnReachable.completeRewardDbTrace_claimQuote_liveness", [_R + "reachableClaimQuoteForwardLiveness_proved"],
     _TR),
    ("TypedRewardAccountDbOpPres.verifiedRewardDbTrace_claimQuote_liveness", [_R + "reachableClaimQuoteForwardLiveness_proved"],
     _TR),
    ("TypedRewardOpenTrace.openRewardDbTrace_claimQuote_liveness", [_R + "reachableClaimQuoteForwardLiveness_proved"],
     "Old trace is open-world (foreign steps + real linked Core). " + _TR),
    ("TypedRewardSettleAndTrace.handleSettleEpoch_exists", [_R + "settleEpochForwardLiveness_proved"],
     "Forward Settle with exact quotePaid, escrow / supply / sink deltas and account frame, but LocalTxSetup + classic SPL. "
     + _NV),
    ("TypedRewardSettleAndTrace.reward_settleEpoch_dispatch_exists", [_R + "settleEpochForwardLiveness_proved"],
     "As handleSettleEpoch_exists. " + _NV),
    ("TypedRewardBurnReachable.completeRewardDbTrace_settleEpoch_liveness_spl_burn", [_R + "settleEpochForwardLiveness_proved"],
     "No reachable Settle: totBids <= escrow, mint supply, PDA / SPL readiness and both overflow bounds are premises; "
     "RewardLedger tracks the quote vault only (no escrow backing). "),
    ("TypedRewardSinkReachable.completeRewardDbTrace_settleEpoch_liveness_wsol_sink", [_R + "settleEpochForwardLiveness_proved"],
     "Baseline carries native != 0 (wSOL escrow); the new sink arm requires splIsNative = 0. " + _NV),
    ("TypedRewardAccountDbOpPres.verifiedRewardDbTrace_settleEpoch_liveness_wsol_sink", [_R + "settleEpochForwardLiveness_proved"],
     "Native wSOL sink with derived bucket bounds; the new sink arm excludes native and derives nothing. " + _NV),
    ("TypedRewardAccountDbOpPres.verifiedRewardDbTrace_preserves_inv", [_R + "rewardLedgerReachable_proved"],
     "CompleteRewardDbInv = accounting + receipts + epochs + custody; RewardLedger covers quoteBacking / pendingBacking / "
     "receipt sums but not targetBacking or custody. " + _TR),
    ("TypedRewardExitLiveness.reward_claims_solvent", [_R + "rewardLedgerReachable_proved"],
     "Content now holds at compiled reachable states (claimed + sum owed <= paid; sum owed <= pending <= vault), but "
     "the baseline quantifies over every model Reach trace and the new one over LocalTxSetup Reward steps of one cfg. "),
    ("TypedRewardExitLiveness.reward_epoch_conserved", [_R + "rewardLedgerReachable_proved"],
     "Ledger gives vault >= buckets only; the per-epoch equality vault + claimed = pot is not stated. "),
    ("TypedRewardOpenWitnessFull.openRewardDbTrace_full_lifecycle_witness", [_R + "feeFundedLifecycleViaCoreNV_proved"],
     "Real linked Core Op 21 funds Start, but mkt.rewardAccrued = 40_000 is a fixture: no Core trade earns the fee "
     "(baseline ran Core.dispatch trade -> fees -> Start -> Bid -> Settle burn -> Claim). "),
    ("TypedRewardOpenWitness.wStart_exec", [_R + "feeFundedStartEpochViaCoreNV_proved"],
     "Concrete real-Core Start witness on a seeded market; CoreClaimRewardCpi discharged only on this chain. ")]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _n + _pins, _v, _S3 + _why + "|| prior: " + _r[:600])

# ---------------- 177abcb..dab27db (3d55ef7..b88c81d #259 Op 12 Audit + f52fe8a..dab27db #268 Matchers L2 / L3)
# Review: proof-ledger/REVIEW-b88c81d.md section 6. Checker BEFORE re-pin: 3d55ef7 and b88c81d 18 / 0 / 0 / 213 / 529
# (Op 12 range: Verify untouched, no ledger-reachable def moved, nothing stale); dab27db 18 / 0 / 3 missing-unreviewed /
# 213 / 526. The 3 stale rows are the S15 limit-matcher rows whose replacements changed in f52fe8a..dab27db (no Matchers
# program source changed): limitFillCallerAuthReturnAndFrame_proved has an identical statement + ctx, but its reachable
# LimitFillCallerAuthReturnAndFrame / LimitFillLegBound changed (binder (j mSlot) -> (slotOf j) with mSlot := slotOf j at
# the single use site, plus new conjuncts: expiry, maxMove band, reduceOnly / pauseOnRamp / postOnly / FOK gates, order
# type, SL / TP / trailing trigger gate via the new orderTriggerFired, TWAP cap + interval); fillOrders_books_svm has the
# same premises and ctx, and its conclusion gains BatchLegElig and a SlotInvariants conjunct (flags &&& 0x1F kept).
# Script-verified (scratch tdeps.py over proof_ledger.index): conclusion-only strengthening, no premise or ctx change.
# The S05 Op 12 rows: 37 baseline statements vs 117 new theorems at b88c81d, 0 hits. Strict restores: NONE.
# Verdicts unchanged (WEAKER); the rows are re-reasoned and re-pinned.
_L3 = ("dab27db #268 re-review (REVIEW-b88c81d.md section 6): replacements STRENGTHENED (L3 LimitFillLegBound gains "
       "expiry / maxMove / flag / trigger-fired / TWAP gates; fillOrders_books_svm gains BatchLegElig; premises and ctx "
       "unchanged). NOT restored: ")
for _old, _why in [
    ("TypedCompanionStrengthened.tryFillOrderSlot_partial_stop_latches_triggered",
     "the latch-on-surviving-partial conjunct is unchanged; still end-of-tx top-level, not per-call tryFillOrderSlot. "),
    ("TypedCompanionStrengthened.tryFillOrderSlot_latched_stop_fills_after_retrace",
     "the new trigger gate is backward (a fill implies latched or fired); the baseline is forward (a latched stop fills "
     "after the mark retraces). "),
    ("TypedCompanionStrengthened.limitMatcher_oco_sync_reduces_sibling",
     "LimitFillBookInvariants (OCO conservation / provenance) is unchanged; the partner reduction by min(fill, r) is "
     "still not stated. ")]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _n, _v, _L3 + _why + "|| prior: " + _r[:600])
# dab27db..73a8384 (9821b6a..73a8384, #229 C13 / C14 onto Core/Audit; content reviewed separately): checker 18 / 0 /
# 4 missing-unreviewed / 212 / 526 at 73a8384 before any re-pin; after the dab27db re-pin above only 1 stays stale.
# AbstractVaultSpecs.handleDepositCollateral_complete: statement + ctx identical (script), its only changed reachable def
# is PostGen (AbstractToken2022VaultCpi.lean:14), which gains the field tok22KeepLam (Token-2022 CPI: a non-T22-owned
# src / dst keeps owner + data and does not lose lamports), every other field byte-identical; PostGen sits in the
# conclusion via VaultResult, so the replacement is strictly stronger: STRONGER kept.
_o, _n, _v, _r = [r for r in R if r[0] == V + "TypedVaultSpecs.handleDepositCollateral_complete"][-1]
add("TypedVaultSpecs.handleDepositCollateral_complete", _n, _v,
    "dab27db..73a8384 re-review (REVIEW-b88c81d.md section 6): statement and section context identical; reachable PostGen "
    "gained tok22KeepLam (non-Token-2022-owned src / dst keep owner, data and lamports >= pre across a Token-2022 CPI), "
    "a conclusion field via VaultResult: STRONGER kept || prior: " + _r[:600])

# ---------------- 73a8384..f9725ff (#263 close: conditional CoreAccepts, Insurance/CrossAudit real-Core exit)
# Review: proof-ledger/REVIEW-f9725ff.md. Checker BEFORE re-pin at f9725ff: 18 / 0 / 5 missing-unreviewed / 213 / 524.
# The 5 stale rows all pin PromiseCrossProgramAudit.insuranceWithdrawLinkedCoreCpiPreservesC13AndClaim_proved: statement
# and ctx identical (script); its only changed reachable defs are insWithdrawCash / insWithdrawPayout, which are let-inlined
# (script: zeta-substituted old body == new body), so the re-pin is safe. Strict restores: NONE (name-stripped match, 529
# WEAKER baselines vs the 74 new / changed public theorems in range: 0 hits; control 18 / 18). That matcher cannot hit
# `theorem x : NamedProp`, so the verdicts below also rest on reading: the new real-Core promises
# (Insurance/CrossAudit RealCoreWithdrawLive / RealCoreDelayedExitLive) are LocalTxSetup (not AgaveTxBounds), classic SPL
# only, and the delayed form is request -> pure slot tick -> withdraw (no intervening txs, Core facts premised at c2).
_IP = "Percolator.Insurance.Proofs."
_S4 = "f9725ff #263 re-review (REVIEW-f9725ff.md): NOT restored. "
for _old, _pins, _why in [
    ("TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end", [_IP + "real_core_delayed_exit_live"],
     "RealCoreDelayedExitLive: forall request -> withdraw over the real Core, exact dest +pay, vault / mkt / dex debits, "
     "witnessed with delay 100 (DelayedExitLiveRealCoreNV). The baseline allows ANY compiled other-users trace "
     "(CompiledInsBufQueueTrace) between request and withdraw; the new form is a pure slot tick, with CoreWithdrawPre "
     "premised at c2; LocalTxSetup, classic SPL. "),
    ("TypedInsWithdrawExists.handleWithdrawK_exists", [_IP + "real_core_withdraw_live"],
     "RealCoreWithdrawLive states exact pool / receipt post (pending / exitCap via withdrawnReceipt) + dest / vault / "
     "mkt / dex settlement over the real Core, but as a top-level LocalTxSetup tx on classic SPL with Core readiness "
     "(CoreWithdrawPre) premised; the baseline is handler-on-any-SvmState (WdHyps) with a frame. "),
    ("TypedCorePoolNavComplete.compiled_insurance_withdraw_exact_share_burn", [_IP + "real_core_withdraw_live"],
     "Forward under PoolBound / RecBound / CoreWithdrawPre; the baseline is backward over every successful handler run "
     "with any CoreInsWithdrawCpiContract handler. "),
    ("TypedCorePoolNavComplete.compiled_buffer_withdraw_exact_share_burn", [_IP + "real_core_withdraw_live"],
     "As the insurance row; no kind-1 (buffer) witness for the real-Core promises. "),
    ("TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_settlement", [_IP + "real_core_withdraw_live"],
     "dest +pay and vault -pay are now both stated (WithdrawSettled), but only forward under the promise premises; "
     "the baseline reads back any run's SPL deltas under EndToEndPoolHyps. ")]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, list(dict.fromkeys(_n + _pins)), _v, _S4 + _why + "|| prior: " + _r[:600])

# f9725ff..ae2be8a (bd7b648 lean-svm 8e28b46 -> 81e160f, #35 silent Op 19 close, #34 Payout SPL / Token-2022 iff on Core
# Ops 9 / 21 / 25 in Core/Audit; d6b8f89; ae2be8a docs). Checker BEFORE re-pin at ae2be8a: 18 / 5 changed / 46
# missing-unreviewed / 182 / 509. All 33 drifted pins (and the 5 FOUND-CHANGED certified / entry / typed_of_exec rows):
# statement + ctx identical (script, REVIEW-f9725ff.md section 7); the only changed reachable defs are program code
# (Core.Impl.closeAccountHandler: CloseWithTombstone -> VerifiedCloseHandlerSilent, same zero + MAGIC_CLOSED writes, no
# log event; Core.SimpleOps.handleCloseAccount / handleInitPortfolio; putPubkey moved to lean-svm DslPubkeyQuery) and the
# Core ELF pin (expectedElfSize 128688 -> 128592, sha d43c661b -> 69f85b93). No spec def moved (CloseCommit unchanged:
# src deleted + dest credited), so verdicts are kept and only fingerprints are re-pinned. Strict restores: NONE (20 new /
# changed public theorems, 0 hits; control 18 / 18); #34 strengthens no ledger row (no WEAKER reason cites Token-2022 on
# Ops 9 / 21 / 25; its promises are Core/Audit PayoutSplV1Iff / PayoutSplDyn2022Iff, not ledger pins).

# ---------------- ae2be8a..e7cbed2 (#266: Insurance Op 2 reads minPayout for every ix.len >= 17 and rejects
# 10..16 B with InvalidInstructionData; InsuranceModule.lean:787-788; insurance ELF 28672 B / c4d66534.. ->
# 28744 B / f452cbdc..; e7cbed2 restates PromiseCompBackwardSafety.handleWithdrawK_minPayout_enforced) ----------------
# Review: proof-ledger/REVIEW-e7cbed2.md. Checker BEFORE re-pin at e7cbed2: 18 / 11 changed / 45 missing-unreviewed /
# 173 / 513. 66 drifted pin entries (old + moved names): 64 have statement + ctx identical (script) and their only changed reachable defs are
# InsuranceModule.withdrawQuery (the new length gate + >= 17 branch) and, for the certified rows, the insurance ELF
# pin (expectedElfSize / expectedSha256Hex); the 9 vault pins also reach PercolatorVault.withdrawQuery, whose hash
# is unchanged. No pinned statement reaches the changed spec defs withdrawMinPayout / WithdrawEnabled.ixLen /
# Kit.WithdrawReadFacts.minEq (script). Backward pins: fewer successful runs, same text. Forward pins: identical
# statements still compile only because their ix is 9 or 17 B. The one genuine statement change is
# handleWithdrawK_minPayout_enforced (below). Strict restores: NONE (1 changed public theorem vs 529 WEAKER
# baselines, 0 hits; control 17 / 17).
# e7cbed2..43453b4 (#321 Reward cleanup, proof / spec refactor, no program or ELF change). Checker at 43453b4 with
# the e7cbed2 pins: 18 / 0 / 9 missing-unreviewed / 213 / 520. 4 drifted pins (claimQuoteForwardLiveness_proved,
# rewardLedgerReachable_proved, feeFundedStartEpochViaCoreNV_proved, feeFundedLifecycleViaCoreNV_proved): their
# `theorem x : NamedProp` text + ctx are identical, and the named Props are restated through definitionally equal
# helpers. ClaimBudget = the same 5 budget conjuncts, with pay = claimPayU64 = the same batchPayoutNat term. In
# ClaimQuoteForwardLiveness the totalBids + virtBids < 2^64 premise moved into ClaimBudget (premise conjuncts
# permuted). runRewardLinked / rewardLinkedOk -> runRewardWithCpi / rewardWithCpiOk with linked =
# [pubkeyToBytes corePid] (same s0, same commit). rewardCoreLinkedCpi -> Audit.coreLinkedCpiRuntime (same
# depthCpiFullHandler call with reg / fb let-bound). So the statements are EQUIVALENT, all 9 rows stay WEAKER, and
# only fingerprints move. Strict restores: NONE (4 changed public theorems in range, 0 hits; control 17 / 17).
# Build note: the ae2be8a strict build failed in Reward/Proofs/RewardCrossFwd.lean (and Verify/Simd0460Safety.lean,
# which no pin imports). feeFundedStartEpochViaCoreNV_proved (RewardCrossNV, row wStart_exec) and
# feeFundedLifecycleViaCoreNV_proved (RewardCrossLifecycleNV, row openRewardDbTrace_full_lifecycle_witness) import
# RewardCrossFwd, so they are compile-gated on the 43453b4 build. Both rows are WEAKER either way.
_S5 = "ae2be8a..e7cbed2 re-review (#266, REVIEW-e7cbed2.md): "
_o, _n, _v, _r = [r for r in R if r[0] == V + "TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced"][-1]
add("TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced", _n, "STRONGER",
    _S5 + "the only statement diff is the floor conjunct `(if ix.len == 17 then ix[9..17] else 0) <= payout` -> "
    "`(if ix.len >= 17 then ix[9..17] else 0) <= payout` (PromiseCompBackwardSafety.lean:67). The two agree at 17 B, "
    "and above 17 B the new form bounds the payout by the real floor instead of 0, so it implies the old conjunct; all "
    "other conjuncts and the single premise `run` are unchanged. It still does not conclude the new length gate "
    "(ix.len = 9 or >= 17); that is stated in Insurance/Audit WithdrawCashOnlyAndBounds. Verdict kept || " + _r[:600])
_o, _n, _v, _r = [r for r in R if r[0] == V + "TypedInsWithdrawMinPayout.handleWithdrawK_rejects_below_minPayout"][-1]
add("TypedInsWithdrawMinPayout.handleWithdrawK_rejects_below_minPayout", _n, _v,
    _S5 + "statement + ctx identical. Through withdrawQuery its 515 now covers every ix.len >= 17 (minPayout = "
    "ix[9..17]), so the earlier 'when ix.len = 17 else 0' text is superseded. Lengths 10..16 fail inside withdrawQuery "
    "(InvalidInstructionData), so they never meet the `withdrawQuery eval = ok v` premise. Verdict kept || " + _r[:900])

# 43453b4..b5b8eea (fb14c64 Simd0460Safety fix; fdaeb81 / 87f8601 / 1b3c77c #220 AgaveNoCoreCpi + companionNonCpi
# constructor, dead oracle footprints + linked_core_callee_view deleted, docs; 07a6a93 / b5b8eea #319 VaultSpotEquity
# dedup). Review: proof-ledger/REVIEW-b5b8eea.md. No program, ELF pin or lean-svm pin change. Checker at b5b8eea with
# the 43453b4 pins: 18 / 0 / 0 / 213 / 529 (no pinned fingerprint reaches CompiledPercolator6Step, VaultSpotNoDilution
# or the deleted decls). Per-decl script: 3 changed Vault Audit defs + 1 changed Vault theorem: VaultSpotNoDilution /
# VaultSpotNoDilutionNV / depositVault_spotNoDilution are WEAKER by text (NAV lines and the Ops 3/9 arm deleted as
# duplicates of WithdrawVaultSpotEquityCap; deposit_ / withdraw_no_dilution_nat now have 0 call sites), the bundle
# VaultSpotEquityPromises is EQUIVALENT up to those two pure-Nat lemmas; CapNV STRONGER (Op 3 leg + lamports, burn).
# CompiledPercolator6Step + companionNonCpi: premise AgaveNoCoreCpi implies CoreRely and `companion` is kept, so the
# same step set (EQUIVALENT); fb14c64 closeAccount_growthReserve_invariant: projection rename (EQUIVALENT); 3 added /
# 11 removed (dead) theorems. Strict restores: NONE (5 new / changed public theorems in 43453b4..b5b8eea vs 529 WEAKER
# baselines, 0 hits; control 18 / 18); none is an instance of a #330-#335 generic. Re-pin only.
# b5b8eea..72de5dd (#306: Vault CrossAudit auditPythScaleOk + Verify pythScaleOk deleted for Oracles/Audit pythScaleOk;
# Verify MarketSpotReady := CrossAudit.AuditMarketSpotReady ∧ (ACTIVE -> prefix-vs-feed key freshness)). Review:
# proof-ledger/REVIEW-72de5dd.md. Checker at 72de5dd with the b5b8eea pins: 18 / 0 / 9 missing-unreviewed / 213 / 520.
# All 12 drifted pins (withdrawVault_{,full_}{cpi_settled,cpi_checked,zero_checked}, delayed_{,full_}settlement_of_ledger,
# VaultClockReady.of_open / of_idle_flat, withdrawVaultSettles_proved, settleMaturedWithdrawSettles_proved): statement +
# ctx identical (script); changed reachable defs only pythScaleOk (byte-identical body, same pow10Loop / MAX_PRICE),
# AuditMarketSpotReady (auditPythScaleOk -> pythScaleOk only), MarketSpotReady (same conjuncts; the ACTIVE-arm key
# freshness moved to a separate ACTIVE -> conjunct, equivalent since the STATUS_* constants differ) and readVaultDex
# (= byteArrayReadPubkey b PvOff.dex.toNat, the old inline term). Verdicts kept, fingerprints re-pinned. Strict
# restores: NONE (0 new / changed public theorems in range).

# ---------------- 72de5dd..97abf93 (92f49e7 / 9019c42 / 53c6bea #265: Op 12 Mode 1 gate per-leg -> portfolio
# `freeCap + sum_k (lockedMm_k + creditedLegPnl_k) < sum_k cachedMm_k` (Kernels sumPortfolioEqLoop / sumPortfolioMmLoop /
# creditedLegPnl / resolveLegMkt / satAdd64), Core ELF 128592 69f85b93 -> 130528 a162bb5c; 9f7f3b5 / 97abf93 #291:
# Payout*Pre -> lean-svm SplChainPre*SelfAuth (field-identical; ConcreteIsOffCurvePda = ed25519IsOffCurve = true),
# RefinesClose{,Silent} deleted (RefinesModel, same defaults), VaultBookBody shared by VaultBookNV / PayoutBookAndIffNV).
# Review: proof-ledger/REVIEW-97abf93.md. Checker at 97abf93 with the 72de5dd pins: 18 / 5 / 45 missing-unreviewed /
# 183 / 509. 40 drifted pins (72de5dd vs 97abf93, script): 38 statement + ctx identical, changed reachable defs only
# handleLiquidateDsl + the 5 new kernels (+ expectedElfSize / expectedSha256Hex for certified_core_*): re-pinned as is
# (ELF pin unreproduced here). Genuine changes (below): healthy_position_immune_to_liquidation (statement) and
# handleLiquidate_partial_second_errors_of_post (SettledHealthy hypothesis). Strict restores: NONE (45 new / changed
# public theorems vs 529 WEAKER baselines, 0 hits; control 18 / 18); no #330-#335 generic exists upstream.
_R265 = ("72de5dd..97abf93 (#265, REVIEW-97abf93.md): ")
_o, _n, _v, _r = [r for r in R if r[0] == V + "TypedCoreExactRules.handleLiquidate_rejects_healthy_victim"][-1]
add("TypedCoreExactRules.handleLiquidate_rejects_healthy_victim", _n, "WEAKER",
    _R265 + "the health hypothesis is now portfolio-wide: `shortfall = 0 ∧ ∀ totMm portEq, sumPortfolioMmLoop = ok totMm → "
    "sumPortfolioEqLoop = ok portEq → totMm ≤ portEq` (program loops, no closed form), conditioned on liqTrail and "
    "checkAllLegsFreshLoop succeeding. The 1fe22d9 hypothesis (target leg cachedMm ≤ capital + lockedMm + posPnl, "
    "shortfall 0) no longer implies rejection: a per-leg-healthy leg of a portfolio with portEq < totMm is now "
    "liquidatable by design (any leg, full size). Portfolio-healthy hedged victims (#265) are newly immune. "
    "INCOMPARABLE, so not STRONGER: WEAKER vs the baseline text || prior: " + _v + ": " + _r[:500])
_o, _n, _v, _r = [r for r in R if r[0] == V + "TypedLiqNoLoop.handleLiquidate_partial_second_errors_of_post"][-1]
add("TypedLiqNoLoop.handleLiquidate_partial_second_errors_of_post", _n, "WEAKER",
    _R265 + "statement text + ctx identical, but its hypothesis SettledHealthy is stronger: `healthy` drops posPnl "
    "(newMargin ≤ capital + lockedMm), new `siblingsHealthy` (every other open leg bankruptMark = 0 ∧ cachedMm ≤ "
    "lockedMm), StackRoom 48 -> 592. The no-loop refusal now covers only fully locked portfolios: WEAKER (was "
    "WEAKER) || prior: " + _r[:600])

# ---------------- 97abf93..d62c15b (5f0ac1f / f9da7b2 / d62c15b #330 [generic-restore B1] ZTS Half 1): new
# Percolator/Audit/ExitStep{,Proofs,Instances}.lean (ExitStepIff schema, exitStep_iff{,_nonCpi,_spl_selfAuth,
# _splDyn_selfAuth,_splClockDyn_selfAuth}, .toStage / .ledgerVC / .solventVC; Core Ops 9 / 21 / 25 instances);
# VaultPayoutsFwd payout_spl*_selfAuth_iff -> payout_spl*_prefix_iff over StrictInput.Prefix 7 (+ LocalTxSetup
# wrappers kept). Review: proof-ledger/REVIEW-d62c15b.md. No program, ELF or lean-svm pin (81e160f) change. Checker at
# d62c15b with the 97abf93 pins: 18 / 0 / 0 / 212 / 530 (no pinned fingerprint drifted). B1 restores: 0 / 61. No B1
# group's op (Core 7, Insurance 0/3/4/5, Reward 0-4, Vault queue ops) has an ExitStepIff instance; Core Ops 9 / 21 / 25
# are B2.ownerpin / B3.ins-wd / B3.rw-core callee contracts, not B1 rows (claimReward_exitStep_* is Core Op 21, not
# Reward ClaimQuote). The Op 9 / 21 / 25 instances are ExitStepIff schema instances but are NOT derived from
# exitStep_iff (proved from payout_spl*_prefix_iff via a VaultSlot -> Fin 7 transport; exitStep_iff* have 0 consumers).
# Strict scan: 45 new / changed public theorems vs 530 WEAKER baselines, 0 hits; control 18 / 18. Re-pin only.

# ---------------- d62c15b..952e58c (a436ef2 / 952e58c lean-svm#127: real Percolator.Matcher (PropAMM matcher.so,
# 12176 B, 70b2b05b, NOT deployed in r16) facts-as-data FullCursorReplayCertificate under Matchers/Proofs/CertBytes/
# (+37K generated lines) + TypedCertifiedMatcherBytes.matcher_elf_refines, CONDITIONAL on MatcherFrontendTcb
# (sourceCorrespondence + boundaryAddrs, never inhabited); lean-svm pin 81e160f -> 2db81bbf: toCheckedArtifact /
# checkedCursor_halts_of_spec / StrictCursorDischargeSpec now take hRegFacts / hNarrowFacts = compute... as explicit
# premises, so certified_core_full_cursor_replay_chain_step / certified_handler_forward_replay_commit gain them; no ELF
# pin change). Review: proof-ledger/REVIEW-952e58c.md. Checker at 952e58c with the d62c15b pins: 18 / 0 / 0 / 212 / 530
# (no pinned fingerprint drifted; the checker does not hash lean-svm). The 5 certified-ELF exception rows (B6 / #335:
# Vault request/withdraw_delayed_exists, Governance unlock_liveness, Incentives reachable_claim_liveness, Reward
# claim_payment_exists) are none of them about the Matcher and the chain is conditional: 0 / 5 restorable. Strict scan:
# 81 new / changed public theorems vs 530 WEAKER baselines, 0 hits; control 18 / 18. Re-pin only.

# ---------------- 952e58c..ac2fe22 (6849312 / e31f8d8 #329 RealCorePidSlot reuses RealCoreNoForge helpers; acd55cd /
# c3e1c96 / dcd2a48 #309 Core Audit vocabulary: mktOracleFresh, splXfer, ceilDiv, liqKSide, liqRawLossNat,
# legsFramedExcept; 8dfc330 / ac2fe22 #330 B1 Half 2a: Percolator/Audit/ExitStepQueueInstances.lean, ExitStepIff
# instances for Insurance Ops 3 / 4 / 5 and Vault Ops 5 (flat portfolio only) / 6). Review: proof-ledger/REVIEW-ac2fe22.md.
# No program, ELF or lean-svm pin (2db81bbf) change. Checker at ac2fe22 with the 952e58c pins: 18 / 0 / 0 / 212 / 530
# (0 of 154 pinned names drifted; no pin reaches a #309 / #329 change). B1 restores: 0 / 61 (reasons below). Strict scan:
# 57 new / changed public theorems vs 530 WEAKER baselines, 0 hits; control 18 / 18.
_S6 = "ac2fe22 #330 B1 Half 2a review (REVIEW-ac2fe22.md): NOT restored. "
_A = "Percolator.Audit."
_SHORT = ("ExitStepIff has no arm for ms.length < n (PrefixWithDup.lenLe and DupViolates both assume n <= ms.length), so "
          "'success => the accounts parsed' of the old statement does not follow. ")
_READ = ("Enabled is `exists fs, action.eval = ok fs` (the program's own query) and no corollary reads off the signer / "
         "key bindings and the written fields. ")
_CHAIN = ("the compose theorem takes two LocalTxSetup premises and gets both successes and the final state from the old "
          "*_cancel_and_rerequest_exists; exitStep_compose assumes run1 / run2 / post, so the instances only add the "
          "commit equations. ")
_FLAT = ("pvRequest_exitStep has Pre := PvFlat (no active leg); the old statement also covers open portfolios. ")
for _old, _pins, _why in [
    ("TypedShareLedgerOps.ins_cancel_effect", ["insCancel_exitStep"],
     _SHORT + "Otherwise covered: InsCancelEnabled + exact commit. "),
    ("TypedWithdrawQueueNi.insRequest_receipt_ni", ["insRequest_exitStep"], _SHORT + _READ),
    ("TypedVaultAmmRewards.compiled_pv_cancelWithdraw_resets_start_slot", ["pvCancel_exitStep"], _SHORT + _READ),
    ("TypedInsRequestCloseExists.ins_requestWithdraw_live_witness", ["insRequest_exitStep"],
     "no witness of the new instance; the old row is a concrete run with exitCap = 40. "),
    ("TypedCancelRequeue.ins_cancel_requeue_cap_growth", ["insCancelRequeue_compose"],
     "No cap-growth inequality is stated; " + _CHAIN),
    ("TypedCancelRequeue.vault_cancel_requeue_cap_growth", ["pvCancelRequeue_compose"],
     "No cap-growth inequality is stated; flat portfolio only; " + _CHAIN),
    ("TypedCancelRequeue.vault_cancel_request_exists", ["pvCancelRequeue_compose"], "Flat portfolio only; " + _CHAIN),
    ("TypedVaultAmmRewards.compiled_pv_requestWithdraw_locks_timer_and_cap", ["pvRequest_exitStep"],
     _FLAT + _SHORT + _READ),
    ("TypedEntrypointDispatch.vault_request_delayed_exists", ["pvRequest_exitStep"], _FLAT),
    ("TypedVaultWithdrawFull.handleRequestWithdrawVault_delayed_exists", ["pvRequest_exitStep"], _FLAT),
]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    assert _v == "WEAKER", _old
    add(_old, list(dict.fromkeys(_n + [_A + p for p in _pins])), _v, _S6 + _why + "|| prior: " + _r[:600])

# ---------------- ac2fe22..9e66e75 (985b2dc #339 matcher witnesses; b407017 / b5ea47a / 901deec / 5cb83ff / 9e66e75
# #229 / #245 Part 1: Core/Audit CoreAuditReachable, C13 / C14 clause 3, WithdrawCollateralIMReachable; Op 23 arm widened).
# Review: proof-ledger/REVIEW-9e66e75.md. No program, ELF or lean-svm pin (2db81bbf) change. Checker at 985b2dc and at
# 9e66e75 with the ac2fe22 pins: 18 / 0 / 0 / 212 / 530 (0 drift). Strict scan over ac2fe22..9e66e75: 46 new / changed
# public theorems vs 530 WEAKER baselines, 0 hits; control 18 / 18. Restores: 0.
_S7 = "9e66e75 #229 / #245 review (REVIEW-9e66e75.md): NOT restored. "
_DOM = ("CoreAuditReachable has no external-program step and no Token-2022 InitDex step, while the old trace admits "
        "foreign transactions; coreAuditReachable_inv is a bespoke induction, not an instance of the B5 generic. ")
_INV = "Percolator.Core.Proofs.coreAuditReachable_inv"
for _old, _why in [
    ("TypedMultiDexUnscopedExit.multiDex_portfolio_le_vault_from_genesis",
     "C13 clause 3 gives bucket sum <= SPL(vault) from genesis but nothing relates one portfolio's capital + "
     "totalLockedMm to totalCapital. "),
    ("TypedMarketSumsTrace.programAgaveTrace_preserves_fullInv",
     "coreChainLedgerInv carries buckets, per-market risk bounds and header margins, not the sums over portfolios and markets (TypedChainBucketSumsConserved). "),
    ("TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory",
     "no debt log or fronted-debt ledger is stated. "),
    ("TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory",
     "no debt log or fronted-debt ledger is stated. "),
    ("TypedResolveDebtTrace.genesis_dispatch_resolveMarket_fronted_le_trace_debt",
     "no debt log or fronted-debt ledger is stated. "),
    ("TypedResolveWinnerHaircut.genesis_dispatch_resolveMarket_winner_haircut_le_trace_debt",
     "no debt log or winner-haircut bound is stated. "),
]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    assert _v == "WEAKER", _old
    add(_old, list(dict.fromkeys(_n + [_INV])), _v, _S7 + _why + _DOM + "|| prior: " + _r[:600])

# ---------------- 9e66e75..5a6f75c (d762b68 / 5a6f75c #343 / #344 / #345: ExitStepIff short-list arm, Scope in Pre /
# Enabled, open-leg Vault Op 5, cancel -> re-request chains from the instances). Review: proof-ledger/REVIEW-5a6f75c.md.
# Only Percolator/Audit/ExitStep*.lean + Percolator.lean changed: no program, ELF or lean-svm pin (2db81bbf) change.
# Checker at 5a6f75c with the 9e66e75 pins: 18 / 0 / 10 / 212 / 520 (the 10 = the rows pinned to ExitStepIff instances,
# whose definition changed). After: 18 / 0 / 0 / 215 / 527. Strict scan: 69 new / changed public theorems vs 530 WEAKER
# baselines, 0 text hits, 6 short-name hits (all decided below); control 18 / 18. FIRST B1 restores: 3 / 61 (owner counted the two read-offs, 2026-12-22).
_S8 = "5a6f75c #343 / #344 / #345 review (REVIEW-5a6f75c.md): "
_OKX = _A + "ExitStepIff.ok_exit"
_BND = ("Old: any successful handler run on any SvmState; new: any successful dispatcher run on the serialized tx under "
        "AgaveTxBounds (runtime-guaranteed; B1 counts this boundary as neutral). The post-state guard (accts r = some a) only "
        "excludes a receipt with 0 lamports: these ops write data words only, and commit reaps only at 0 lamports. ")
for _old, _pins, _new, _why in [
    ("TypedShareLedgerOps.ins_cancel_effect", ["insCancel_exitStep", "ins_cancel_effect"], "STRONGER",
     "the instance itself is the replacement (0 glue; ok_exit = its mp + commit). parse => PrefixWithDup 2; writable / "
     "owner / size / magic => InsCancelEnabled; only bytes 88..128 change, pending = 0 => exact cancelContract commit. "
     "The named corollary (7 lines) alone is NOT enough: it drops writable, size, magic and the frame. "),
    ("TypedWithdrawQueueNi.insRequest_receipt_ni", ["insRequest_exitStep", "insRequest_receipt_ni"], "STRONGER",
     "10 glue lines + insReq_inv (9), Op 4's one read-off of Enabled (ACCEPT (c), owner 2026-12-22). parse, signer, "
     "receipt.owner = signer: same; every other account is unchanged (old: every other receipt's 7 fields); the old "
     "'R = the receipt but not its owner' case is contradictory. Adds pending / requestSlot. "),
    ("TypedVaultAmmRewards.compiled_pv_cancelWithdraw_resets_start_slot",
     ["pvCancel_exitStep", "compiled_pv_cancelWithdraw_resets_start_slot"], "STRONGER",
     "10 glue lines + pvCancel_inv (10), Op 6's one read-off of Enabled (ACCEPT (c), owner 2026-12-22). parse, signer, receipt.owner, receipt.vault, 4 zeroed fields, startSlot = slot: all same. "),
]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    assert _v == "WEAKER", _old
    add(_old, [_A + p for p in _pins] + [_OKX], _new,
        _S8 + ("RESTORED as ExitStepIff instance: " if _new == "STRONGER" else "NOT restored (glue rule only): ") + _why + _BND + "|| prior: " + _r[:600])

_GAP = ("The old row allows any state between the two txs that keeps the receipt (vault row: also the vault), with a later "
        "slot and a changed NAV; exitStep_compose needs the request to run on the cancel's own commit in the same slot. ")
_VSG = "Vault chain fixes signers = [owner], owner read-only and no trailing account on the cancel. "
_CAP = "Inequality is right (old <= new; strict when req * nav1 + total <= req * nav2), but nav2 is the NAV before the cancel. "
for _old, _pins, _why in [
    ("TypedCancelRequeue.ins_cancel_requeue_cap_growth", ["ins_cancel_requeue_cap_growth"],
     _CAP + _GAP + "Glue: 9 lines on top of the 88-line bespoke insCancelRequeue_compose. "),
    ("TypedCancelRequeue.vault_cancel_requeue_cap_growth", ["vault_cancel_requeue_cap_growth"],
     _CAP + _GAP + _VSG + "Glue: 13 lines on top of the 96-line bespoke pvCancelRequeue_compose. "),
    ("TypedCancelRequeue.vault_cancel_request_exists", ["vault_cancel_request_exists", "pvCancelRequeue_compose"],
     _GAP + _VSG + "Glue: 2 lines on top of the 96-line bespoke pvCancelRequeue_compose. "),
    ("TypedVaultAmmRewards.compiled_pv_requestWithdraw_locks_timer_and_cap", ["pvRequest_exitStep"],
     "the old row starts from success alone; the instance says nothing about a successful run unless PvRequestPre "
     "(PortfolioReady, NAV fit, LocalTxSetup or idle) is assumed, does not conclude that the NAV scan passed, and no "
     "corollary reads off Enabled. "),
    ("TypedEntrypointDispatch.vault_request_delayed_exists", ["pvRequest_exitStep"],
     "open legs are now covered, but no corollary derives PvRequestPre and Enabled from the old premises or reads off "
     "ReqPost; pvRequest_eval fixes signers = [owner] and the write flags. "),
    ("TypedVaultWithdrawFull.handleRequestWithdrawVault_delayed_exists", ["pvRequest_exitStep"],
     "open legs are now covered, but no corollary derives PvRequestPre and Enabled from the old premises or reads off "
     "ReqPost; pvRequest_eval fixes signers = [owner] and the write flags. "),
    ("TypedInsRequestCloseExists.ins_requestWithdraw_live_witness", ["insRequest_exitStep"],
     "no witness of the instance landed; the old row is a concrete run with exitCap = 40. "),
]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    assert _v == "WEAKER", _old
    add(_old, [_A + p for p in _pins], _v, _S8 + "NOT restored. " + _why + "|| prior: " + _r.split("|| prior: ", 1)[1][:600])

# ---------------- 5a6f75c..dea6d16 (#353 #292, #335 contracts, #355 #346 otherProgram / splToken steps, #356 #333).
# Review: proof-ledger/REVIEW-dea6d16.md. single_winner_haircut_le is back word for word (SAME). #355 widened
# CoreAuditReachable, so the six rows pinned to coreAuditReachable_inv were re-reviewed: still WEAKER.
_S9 = "dea6d16 #355 review (REVIEW-dea6d16.md): NOT restored. "
_DOM9 = ("CoreAuditReachable now has other-program and SPL Token steps (the latter under splTokenLamportRule); it still lacks "
         "Token-2022 InitDex, Core by CPI from Vault / Insurance and CPI writes to accounts the outer program does not own, and "
         "coreAuditReachable_inv is a bespoke induction, not an instance of the B5 generic. ")
for _old, _why in [
    ("TypedMultiDexUnscopedExit.multiDex_portfolio_le_vault_from_genesis",
     "nothing relates one portfolio's capital + totalLockedMm to totalCapital. "),
    ("TypedMarketSumsTrace.programAgaveTrace_preserves_fullInv",
     "coreChainLedgerInv does not carry the sums over portfolios and markets. "),
    ("TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory",
     "no debt log or fronted-debt ledger is stated. "),
    ("TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory",
     "no debt log or fronted-debt ledger is stated. "),
    ("TypedResolveDebtTrace.genesis_dispatch_resolveMarket_fronted_le_trace_debt",
     "no debt log or fronted-debt ledger is stated. "),
    ("TypedResolveWinnerHaircut.genesis_dispatch_resolveMarket_winner_haircut_le_trace_debt",
     "no debt log or trace-level winner-haircut bound is stated. "),
]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    assert _v == "WEAKER" and _INV in _n, _old
    add(_old, _n, _v, _S9 + _why + _DOM9 + "|| prior: " + _r.split("|| prior: ", 1)[1][:600])

# ---------------- dea6d16..85faf3f (#358, #334 / #330 arithmetic rows). reward_resolved_submin_zero_virt_clears and
# vault_amm_exit_trigger_iff are back word for word (SAME). Review: proof-ledger/REVIEW-85faf3f.md.
_o, _n, _v, _r = [r for r in R if r[0] == V + "TypedModuleMathAndIns.first_ins_deposit_locks_donation"][-1]
assert _v == "WEAKER"
add(_o, [V + "InsFirstDeposit.first_ins_deposit_locks_donation"], "EQUIVALENT",
    "85faf3f #358 review (REVIEW-85faf3f.md): RESTORED. Same statement; the payout is the program's insWithdrawPayoutNat mint S S "
    "instead of the generic redemptionOf mint S S, equal because S > 0. || prior: " + _r[:600])

# ---------------- Pure* model layer (ef580aa, 4f0055c) ----------------
ix = pl.index(REV)
for e in pl.read_tsv(os.path.join(HERE, "ledger.tsv")):
    n = e["name"]
    if n.startswith(V + "Pure") and n not in ix.full and not any(r[0] == n for r in R):
        add(n, [], "MODEL-DROPPED",
            "pure-model lemma (never an ELF-bytes guarantee); compiled counterparts are the Typed*/Abstract* compiled-handler theorems, "
            "e.g. AbstractCore21TierA.compiled_core21_trace_tierA per PROOFS.md")


def resolve(n):
    for k in (n, V + n):
        if k in ix.full:
            return ix.full[k]
    c = ix.short.get(n.split(".")[-1], [])
    c = [d for d in c if d["name"].endswith(n)]
    if len(c) == 1:
        return c[0]
    d, how, _ = pl.lookup(ix, n if n.startswith("Percolator") else V + n)
    if d is not None:  # unique same-short-name decl (namespace move); its fingerprint is what gets pinned
        return d
    raise SystemExit(f"cannot resolve replacement {n} at {REV}: {[d['name'] for d in c]}")


# ---------------- 85faf3f..923aafc: rows that were SAME. The statement is word for word the same; only the program code it
# reaches was ported or fixed. Review: proof-ledger/REVIEW-923aafc.md.
for n in (
    "Percolator.Verify.TypedTradeAndLiqSpecs.checkAllLegsFreshLoop_snapshot",
    "Percolator.Verify.TypedCertifiedEwmaOracle.entry_ok_iff",
    "Percolator.Verify.TypedCertifiedLimitMatcher.entry_ok_iff",
    "Percolator.Verify.TypedCertifiedMatcher.entry_ok_iff",
    "Percolator.Verify.TypedCertifiedOracleAdapter.entry_ok_iff",
    "Percolator.Verify.TypedCertifiedOracleAmmMatcher.entry_ok_iff",
    "Percolator.Verify.TypedGovernanceSpecs.gov_unlock_owner_only_and_disjoint_from_voting",
    "Percolator.Verify.TypedTradeAndLiqSpecs.handleRefreshLeg_spec",
    "Percolator.Verify.TypedOracleAmmSpecs.oracleAmm_match_bounds_and_return_header",
    "Percolator.Verify.TypedCompanionFixes.percolatorVault_depositVault_enforces_ix_len",
    "Percolator.Verify.TypedCompanionFixes.percolatorVault_initVault_enforces_minDeposit_le_depositCap",
    "Percolator.Verify.TypedOracleAmmSpecs.quoteBody_risk_and_header",
    "Percolator.Verify.TypedTradeAndLiqSpecs.requirePortfolioIm_header",
):
    add(n, [n], "EQUIVALENT",
        "923aafc review (REVIEW-923aafc.md): statement word for word unchanged; the program code it reaches was ported to the DSL "
        "or fixed (#363, #366, #367, #372, #373, #375; #270, #273, #274, #275), and it is proved again")


# f57f66fb (#332, #333, #334): lost pool, claim and redemption promises are back (REVIEW-923aafc.md).
add('Percolator.Verify.TypedWithdrawQueueNi.protected_payout_never_shrinks', ['Percolator.Verify.InsPoolRuns.protected_payout_never_shrinks'], 'EQUIVALENT',
    "923aafc review (REVIEW-923aafc.md): RESTORED by f57f66fb: other users' deposits, requests, cancels and withdrawals, in any order, never lower a waiting payout; same claim over the program's own mint and payout formulas")
add('Percolator.Verify.TypedMigrationBounty.bounty_pv_sequential_redemptions', ['Percolator.Verify.VaultRedemptions.bounty_pv_sequential_redemptions'], 'EQUIVALENT',
    "923aafc review (REVIEW-923aafc.md): RESTORED by f57f66fb: any run of vault redemptions that leaves the dead shares pays at most the vault's capital")
add('Percolator.Verify.TypedBufferNavAndBounty.insPoolTrace_nav_nondecreasing', ['Percolator.Verify.InsPoolNav.insPoolTrace_nav_nondecreasing'], 'STRONGER',
    '923aafc review (REVIEW-923aafc.md): RESTORED by f57f66fb: value per share never falls over any run while the market is not resolved')
add('Percolator.Verify.TypedResolveWinnerHaircut.resolve_winner_haircut_bound', ['Percolator.Verify.ResolveWinnerHaircut.resolve_winner_haircut_bound'], 'EQUIVALENT',
    "923aafc review (REVIEW-923aafc.md): RESTORED by f57f66fb: a winner's haircut at resolve is at most the uncovered loss")
add('Percolator.Verify.TypedLiqSameMktMath.adlDust_jump_boundary', ['Percolator.Verify.AdlDustBoundary.adlDust_jump_boundary'], 'STRONGER',
    '923aafc review (REVIEW-923aafc.md): RESTORED by f57f66fb: the one-atom margin jump at the first auto-deleveraged unit')


# ---------------- 923aafc..d523fce (#342, #378, #274, #273). Review: proof-ledger/REVIEW-d523fce.md. 90 rows flagged: 88 with
# the statement word for word unchanged (pinned again), 2 with a changed statement, both weaker by design.
for _old, _why in [
    ("TypedTradeAndLiqSpecs.tradeCore_openImChecks",
     "WEAKER BY DESIGN (#342): an opening trade still runs a margin check on both sides, but the check is requireTradeIm, which "
     "counts funded gains of sibling legs, no longer the strict requirePortfolioIm. Open risks: #380 (leverage), #381 (the same "
     "gain counted twice). "),
    ("TypedVaultCancelExists.vault_cancel_dispatch_exists",
     "WEAKER BY DESIGN (#378): new premise pvCancelHeld = false. The owner of a queued exit can cancel, except when the request "
     "was queued before the takeover was armed and other armed shares would remain (error 515). The exit itself is not affected. "),
]:
    _o, _n, _v, _r = [r for r in R if r[0] == V + _old][-1]
    assert _v in ("EQUIVALENT", "STRONGER"), _old
    add(_old, _n, "WEAKER", "d523fce review (REVIEW-d523fce.md): " + _why + "|| prior: " + _v + ": " + _r[:600])


# d523fce..9935cc0 (#275 Incentives Ops 0-8, partial port): 6 rows flagged, every statement word for word the same; only the
# program code and the pinned size / hash of incentives_module.so changed. Pinned again, no verdict changed.

# 9935cc0..e62209c (#270 Core Ops 2, 12, 13, 23, partial port): 56 rows flagged, every statement word for word the same; only the
# program code and the pinned size / hash of percolator.so changed. Pinned again, no verdict changed.

# e62209c..d0b39c8 (#272 Insurance Ops 0, 1, 2): rows flagged, every statement word for word the same; the program code and the
# pinned size / hash of insurance_module.so changed, and navRec names the satAdd64 of InsuranceModule (same definition). No verdict changed.

# d0b39c8..f79aa6a (#275 Incentives Op 6, #270 removal of undeployed Core text): 6 rows flagged, the text of the three theorems behind
# them is word for word the same. The Incentives code changed on purpose: Op 6 pays the rent to the owner only (before: any address), so
# incWrites 6 is [1, 2] instead of [1, 3]. The promise about Op 6 itself got stronger (rent to the owner, the record is dead for the
# rest of the transaction). No verdict changed. handleTradeWithMatcher_spec, named in the S01-S12 notes, was removed with the
# undeployed handler it spoke about; the audited Trade promises cover the deployed one.

# f79aa6a..1fdb4c9 (#270 Core audit text): 16 rows flagged because definitions they use moved to Core/Audit/Vocabulary.lean or were
# merged (one ledger for the five DEX totals, one formula for the effective quantity). All 12 programs are byte-identical.
# legAdlDustNat is written out now and differs from the kernel only for quantities of 2^64 or more; legMarginNat never passes one
# (the effective quantity is at most the leg's 64-bit rawBasis). No verdict changed.

# 1fdb4c9..bec6b6e (#392 accounts must hold lamports, lean-svm 1023dc3): 166 rows flagged, 168 replacement names compared with 1fdb4c9.
# 165 are word for word the same. handleClearDeadLeg_spec and clearDeadLegClose_ctx only write the cursor as Cursor.fixed.
# op19_closeAccount_constructive has a new premise: the account that is closed has lamports (#392). An account without lamports does not
# exist on chain, so no user loses a way to close. Proof build at bec6b6e: PROOF-EXIT=0, no sorryAx. No verdict changed.

# bec6b6e..8ffe338 (#272 Insurance Ops 2, 4, 5 as declared handlers, new Op 6 Forfeit). Proof build at 8ffe338: PROOF-EXIT=0, no
# sorryAx. Theorems about the old hand-written functions are gone; the short promises in Percolator/Insurance/Audit cover them.
_P = "Percolator.Insurance.Proofs."
_DEP = [_P + "DepositExamples.deposit_promises", _P + "failedCallChangesNothing"]
_REQ = [_P + "ExitExamples.request_promises", _P + "failedCallChangesNothing"]
_CAN = [_P + "CancelPromises.cancel_promises", _P + "failedCallChangesNothing"]
_FOR = [_P + "ExitExamples.forfeit_promises"]
for _old, _new, _v, _why in [
    ("TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot", _CAN, "", "RequestIsGone: the time for rewards starts at the slot of the cancel."),
    ("TypedInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot", _CAN, "", "RequestIsGone: the time for rewards starts at the slot of the cancel."),
    ("TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer", _REQ, "", "RequestIsQueued: unlock = slot + waiting time, limit = worth now."),
    ("TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer", _REQ, "", "RequestIsQueued: unlock = slot + waiting time, limit = worth now."),
    ("TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay", _REQ, "", "OneRequestAtATime: 0 < delay."),
    ("TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId", _REQ, "", "OnlyTheOwner: Bound asks for the pool's own market, which still exists."),
    ("TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap", _REQ, "",
     "A request on a gone or replaced market is refused now (OnlyTheOwner), so none is queued with a limit above 0. Forfeit is the way out."),
    ("TypedInsuranceSpecs.compiled_deposit_binds_marketId", _DEP, "", "The deposit goes into the pool's own market."),
    ("TypedInsuranceSpecs.compiled_deposit_pricing_and_cpi", _DEP, "", "Price and the call to Core are promises of Deposit."),
    ("TypedInsuranceSpecs.compiled_insDeposit_refines_insPoolStep", _DEP + ["Percolator.Verify.PromiseInsuranceTxSpecs.tx_insDeposit_refines_gen"], "",
     "The step of the pool is tx_insDeposit_refines_gen, assuming Core's contract as before."),
    ("TypedInsuranceSpecs.depositSpec_of_run", _DEP, "", "The facts of a successful run are the promises of Deposit."),
    ("TypedInsuranceSpecs.insuranceModule_depositK_rejects_truncated_minShares", _DEP, "", "At least 17 bytes; the 9-byte form is refused too."),
    ("TypedInsuranceSpecs.insuranceModule_deposit_enforces_ix_len", _DEP, "", "At least 17 bytes."),
    ("TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists", _REQ + _FOR, "WEAKER",
     "WEAKER BY DESIGN: a request with extra accounts, for worthless shares, or on a gone or replaced market is refused now (before: queued "
     "with limit 0, which paid nothing). OwnerCanRequest states when it succeeds, RequestOrForfeit that no holder is stuck."),
    ("TypedInsCancelExists.ins_cancel_dispatch_exists", _CAN, "WEAKER",
     "WEAKER BY DESIGN: a cancel with extra accounts or without an open request is refused now. OwnerCanAlwaysCancel: whoever has a request can cancel it."),
    ("TypedCancelRequeue.ins_cancel_request_exists", _CAN + _REQ + ["Percolator.Verify.PromiseInsBufDelayedExitFwd.ins_buf_cancel_and_rerequest_exists"], "WEAKER",
     "WEAKER BY DESIGN: needs an open request, exact accounts and shares that are worth something."),
]:
    _o, _n, _ov, _r = [r for r in R if r[0] == V + _old][-1]
    add(_old, _new, _v or _ov, "8ffe338 review: " + _why + " || prior: " + _ov + ": " + _r[:600])
# All other rows flagged here: same statement, or the same claim in the words of the new handlers with the refusals named above.

# 8ffe338..7450da7 (closed accounts are emptied and handed back to the System Program; Core records; lean-svm a2a3369): 84 rows flagged,
# 75 replacement names compared with 8ffe338. 72 are word for word the same. compiled_closeReceipt_auth, close_step_reaped and
# close_verified now describe the emptied account (no lamports, no data, System owner) in place of the closed mark; nothing a user had is
# lost. Proof build at 7450da7: PROOF-EXIT=0, no sorryAx. No verdict changed.

# 7450da7..bfde849 (Insurance records and promises, vault Ops 5 to 8 as declared handlers that are not wired in yet): 53 rows flagged,
# 47 replacement names compared with 7450da7, all word for word the same. All 12 programs are byte-identical.
# Proof build at bfde849: PROOF-EXIT=0, no sorryAx. No verdict changed.

# bfde849..b9eb060 (Governance Ops 1 to 3 as declared handlers; Reward Ops 2 to 4 beside the old module): 7 rows flagged. Four Insurance and
# Core rows only follow a definition, statement word for word the same. The three Governance rows now say it with the new promises, over
# accounts and coins in place of program memory. governance_module.so has new bytes, the other 11 programs are byte-identical.
# Proof build at b9eb060: PROOF-EXIT=0, no sorryAx. No verdict changed.
_G = "Percolator.Governance.Proofs.Lock."
_o, _n, _ov, _r = [r for r in R if r[0] == V + "TypedGovernanceSpecs.gov_unlock_owner_only_and_disjoint_from_voting"][-1]
add("TypedGovernanceSpecs.gov_unlock_owner_only_and_disjoint_from_voting", [_G + "unlockPaysTheOwner", _G + "unlockWorks"], _ov,
    "b9eb060 review: UnlockPaysTheOwner: only the owner, only after the lock, exactly the amount; nothing but escrow, vault and the named token "
    "account changes. UnlockWorks: no proposal or realm state can stop it. || prior: " + _ov + ": " + _r[:600])

# b9eb060..86d5cfb (PropAMM Init and EWMA crank and settlement as declared handlers): 7 rows flagged. Six say word for word the same and only
# follow a definition. certified_ewmaOracle_crank_sound is worded anew: CrankProgram (what every successful crank read, called and wrote, with
# the exact price of crankPlan) and the step bound, in place of the trace over program memory; it assumes CpiPolicyNested. Proof build at
# 86d5cfb: PROOF-EXIT=0, no sorryAx. No verdict changed.
# 86d5cfb..f932590 (Reward swap; EWMA file touched): 2 EWMA rows flagged, statements word for word the same. New bytes: ewma_oracle and
# reward_module; the other 10 programs are byte-identical. Proof build at f932590: PROOF-EXIT=0, no sorryAx. No verdict changed.
# f932590..c5cb776 (Governance Ops 0 to 3, 7 and 9 with promises in the shared words; Incentives as declared handlers beside the old module;
# the new OracleAmm context): 7 rows flagged. Five say word for word the same and only follow a definition. The two Governance rows below and
# above now stand on the promises of OpenRealm, Propose, LockCoins and UnlockCoins. unlock_works also asks for the size of the data of the
# vault authority. Proof build at c5cb776: PROOF-EXIT=0, no sorryAx, 48/48 certified. No verdict changed.
_G = "Percolator.Governance.Proofs.Lock."
_o, _n, _ov, _r = [r for r in R if r[0] == V + "TypedGovernanceSpecs.gov_unlock_owner_only_and_disjoint_from_voting"][-1]
add("TypedGovernanceSpecs.gov_unlock_owner_only_and_disjoint_from_voting", [_G + "unlock_effect", _G + "unlock_works"], _ov,
    "c5cb776 review: the promises UnlockCoins.Effect and UnlockCoins.Works in the shared words say what the two older promises said || " + _r[:700])
# c5cb776..0c6c67f (Governance Finalize and Veto as declared handlers; EWMA price scaling out of line; lean-svm 72f00a7): 9 rows flagged. Eight
# say word for word the same and only follow a definition. gov_participation_risk_free now stands on Finalize.WhoCan and Finalize.Effect, which
# say what the older finalize part said. Proof build at 0c6c67f: PROOF-EXIT=0, no sorryAx, 48/48 certified. No verdict changed.
# 0c6c67f..3cc2e41 (Incentives as fourteen declared handlers): 6 rows flagged. certified_incentivesModule_claimEpoch_sound and
# incentives_claimEpoch_strictly_bounded now speak of real accounts: who may claim, the exact payout, one call, nothing else changes; stronger.
# Four WEAKER rows stand on percolator6_multiProg_preserves_c13: same words, but its premise progAdm changed for Incentives. It now covers all of
# its operations, and asks that called programs behave as Solana allows (CpiPolicyNested) and that the program ids differ. Stays WEAKER.
# Build at 3cc2e41: 48/48 certified, PROOF-EXIT=0, no sorryAx. No verdict changed.
# 3cc2e41..252c3b4 (Insurance CloseReceipt, the limit order book and the last three Governance votes as declared handlers; a first price in the
# EWMA oracle; lean-svm 46de285): 73 rows flagged. Of the 59 theorems below them 48 say word for word the same; only definitions under them were
# ported. Checked with care:
# - EWMA: a first price has no step limit, but only a market without open positions gets one. The step limit always spoke of markets with
#   positions, so it is as strong as before.
# - percolator6_multiProg_preserves_c13: same words, its premise progAdm now covers all operations of Governance too, and asks for them what it
#   already asked for Incentives (CpiPolicyNested, different program ids). Its four rows stay WEAKER.
# - close_enabled and its companions: exactly two accounts now, and the receipt has lamports. close_verified (a helper) asks for stack room and
#   alignment; the promise CloseReceipt.OnlyAndAlwaysIfAllowed asks for neither.
# - gov_participation_risk_free: the part about CastVote now is Vote.OnlyIf and Vote.Effect, about real accounts.
# Build at 252c3b4: 48/48 certified, PROOF-EXIT=0, no sorryAx.
def _again(old, news, verdict, why, at="252c3b4"):
    _r = [r for r in R if r[0] == V + old][-1]
    add(old, news, verdict or _r[2], at + " review: " + why + " || prior: " + _r[2] + ": " + _r[3][:700])


_CR = "Percolator.Insurance.Proofs.close_promises"
_again("TypedWithdrawQueueNiAgave.insClose_requires_owner_signer", [_CR, V + "PromiseInsBufDelayedExitFwd.close_enabled",
       V + "PromiseInsBufDelayedExitFwd.close_refines"], None,
       "compiled_closeReceipt_auth is gone; CloseReceipt.OnlyAndAlwaysIfAllowed says the same of real accounts, in both directions")
_again("TypedModuleMathAndIns.insModule_close_requires_empty_receipt", [_CR, V + "PromiseInsBufDelayedExitFwd.close_enabled"], None,
       "compiled_closeReceipt_auth is gone; CloseReceipt.OnlyAndAlwaysIfAllowed: closing succeeds exactly for an empty receipt whose owner signs")
_LB = "Percolator.Matchers.Proofs.limitBook_complete"
_PB = V + "PromiseLimitBook."
_again("TypedCompanionStrengthened.limitMatcher_oco_sync_reduces_sibling", [_PB + "limitMatcher_oco_fill_decrement", _PB + "answered", _LB],
       "STRONGER", "now stated, for every offer of a real transaction: the linked order loses min(fill, its size), and at 0 it is inactive "
       "and both links are cleared")
_again("TypedCompanionStrengthened.tryFillOrderSlot_partial_stop_latches_triggered", [_PB + "answered", _LB], "STRONGER",
       "now stated: Fill.Effect gives the orders after every fill (`filled`); a stop, take-profit or trailing order with a rest gets FIRED")
_again("TypedCompanionStrengthened.tryFillOrderSlot_latched_stop_fills_after_retrace", [_LB], "STRONGER",
       "now stated forward: FillWorks, every allowed fill goes through, and Triggered holds by FIRED alone, whatever the mark is now")
# 252c3b4..6d428d8 (PercolatorVault and OracleAmmMatcher taken out until after the port, percolator-lean#409): 39 rows flagged. 34 are only
# about these two programs: PARKED, with the verdict that they had at 252c3b4. All their sources are on upstream's branch vault-oracleamm-archive
# (= 252c3b49). The other five: certified_incentivesModule_claimEpoch_sound says word for word the same, only the vault receipt's layout has
# another home; percolator6_multiProg_preserves_c13 says the same words about six programs instead of eight. No verdict changed there.
for _n in [
    "Percolator.Verify.TypedCancelRequeue.vault_cancel_request_exists",
    "Percolator.Verify.TypedCancelRequeue.vault_cancel_requeue_cap_growth",
    "Percolator.Verify.TypedCertifiedOracleAmmMatcher.certified_oracleAmm_config_requires_authority",
    "Percolator.Verify.TypedCertifiedOracleAmmMatcher.certified_oracleAmm_quote_sound",
    "Percolator.Verify.TypedCertifiedOracleAmmMatcher.entry_ok_iff",
    "Percolator.Verify.TypedCertifiedPercolatorVault.certified_percolatorVault_withdraw_delayed_exists",
    "Percolator.Verify.TypedCertifiedPercolatorVault.entry_ok_iff",
    "Percolator.Verify.TypedCompanionFixes.percolatorVault_depositVault_enforces_ix_len",
    "Percolator.Verify.TypedCompanionFixes.percolatorVault_initVault_enforces_minDeposit_le_depositCap",
    "Percolator.Verify.TypedCompanionStrengthened.oracleAmm_match_enforces_paused_allowed_and_caps",
    "Percolator.Verify.TypedCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds",
    "Percolator.Verify.TypedCompanionSuite.pv_dust_burn_exit_gate_passes",
    "Percolator.Verify.TypedEntrypointDispatch.vault_request_delayed_exists",
    "Percolator.Verify.TypedEntrypointDispatch.vault_withdraw_delayed_exists",
    "Percolator.Verify.TypedMigrationBounty.bounty_pv_sequential_redemptions",
    "Percolator.Verify.TypedOracleAmmSpecs.oracleAmm_match_bounds_and_return_header",
    "Percolator.Verify.TypedOracleAmmSpecs.quoteBody_risk_and_header",
    "Percolator.Verify.TypedVaultAmmRewards.compiled_pv_cancelWithdraw_resets_start_slot",
    "Percolator.Verify.TypedVaultAmmRewards.compiled_pv_requestWithdraw_locks_timer_and_cap",
    "Percolator.Verify.TypedVaultAuditSpecs.op7_full_preconditions_and_ungriefability",
    "Percolator.Verify.TypedVaultAuditSpecs.op8_full_preconditions_and_symmetric_ungriefability",
    "Percolator.Verify.TypedVaultCancelExists.vault_cancel_dispatch_exists",
    "Percolator.Verify.TypedVaultCpiDischarge.handleWithdrawVault_end_to_end",
    "Percolator.Verify.TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end",
    "Percolator.Verify.TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch",
    "Percolator.Verify.TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general",
    "Percolator.Verify.TypedVaultWithdrawFull.handleRequestWithdrawVault_delayed_exists",
    "Percolator.Verify.TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists",
    "Percolator.Verify.TypedVaultWithdrawFull.handleWithdrawVault_full_exists",
    "Percolator.Verify.TypedVaultWithdrawFull.handleWithdrawVault_open_lp_exists",
    "Percolator.Verify.TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity",
    "Percolator.Verify.TypedWithdrawQueueNiAgave.pvCancel_requires_owner_signer",
    "Percolator.Verify.TypedWithdrawQueueNiAgave.pvDeposit_requires_owner_signer",
    "Percolator.Verify.TypedWithdrawQueueNiAgave.pvWithdraw_requires_owner_signer",
]:
    _r = [r for r in R if r[0] == _n]
    add(_n, ["program:" + ("oracle_amm_matcher" if "oracleamm" in _n.lower() else "percolator_vault")], "PARKED", "taken out with its program in 6d428d8 until after the port (#409); on branch vault-oracleamm-archive (252c3b49). "
        + (f"Verdict at 252c3b4: {_r[-1][2]}, by {', '.join(_r[-1][1])}: {_r[-1][3][:500]}" if _r else "At 252c3b4: the original itself."))
# Build at ab09741: 40/40 certified, PROOF-EXIT=0, no sorryAx. Pinned at 20b68f1 (hash of ewma_oracle in the index; two rows follow it): 40/40, all 10 hashes found.
# 6d428d8..ab09741 (EwmaOracle Init, then Insurance Deposit, RequestWithdraw, CancelWithdraw and Forfeit as declared handlers): 52 rows flagged.
# Of the 37 theorems below them 32 say word for word the same; only definitions under them were ported. Read with care:
# - Deposit, Request, Cancel, Forfeit: the promises are written new. `Allowed` is one list for both directions, so Request, Cancel and Forfeit
#   say exactly when a call succeeds. The sentences named in the notes above are parts of it now: OnlyTheOwner, OneRequestAtATime, RightMarket
#   and FairPrice are in Allowed, RequestIsQueued is IsQueued. Every old promise was compared by reading; none is weaker for a pool that exists.
# - Two things changed on purpose: a deposit takes the classic SPL Token program only, and Request and Forfeit ask for exactly the size of a pool.
#   A pool is a program address that InitPool allocates with exactly this size, and nothing resizes it, so no holder loses a way out.
# - RequestReady, DelayedExitLive and RealCoreDelayedExitLive have this size as a condition; `price` and tx_insDeposit_refines_gen only name the
#   new entry. ModuleInsStep and ModuleBufStep the same.
_again("TypedCertifiedEwmaOracle.certified_ewmaOracle_init_pins_authorities", [_TC + "EwmaOracle.certified_ewmaOracle_init_sound",
       "Percolator.Oracles.Proofs.EwmaInit.initPromises"], "STRONGER",
       "Init is a declared handler: WhoCan says exactly when it succeeds, Effect gives the whole record, SettingsFixed holds over any history. "
       "Left out on purpose (percolator-lean#409): the account named as Core need not be executable; the market must be owned by it", "ab09741")
# Build at 5b6d71e: 36/36 certified (9 programs), PROOF-EXIT=0, no sorryAx.
# Pinned again at 4f880d8 (builds of 8971b0b, 2f48b51 and 4f880d8: 36/36, PROOF-EXIT=0, no sorryAx). 13 rows were flagged, all read, no verdict
# changed: 6 are the oracle programs (one feed reader for both, new bytes; the sentences say the same per format, and the freshness of a Pyth
# price is in AdapterRead.Pyth and AdapterCrank.Age now); 3 hang on Insurance bundles where Works is called SomeCallSucceeds; 4 hang on the
# example of a matcher trade, which has one more part (f167a178). The one name that changed is changed in rows-5b6d71e.tsv, too.
# ---------------- The declared-handler port on main (5b6d71e): 147 rows whose theorem is gone or changed. Review: REVIEW-5b6d71e.md; one
# line per row in rows-5b6d71e.tsv (old name, old file, finding, sentences of the new pages with file:line at 5b6d71e, why).
# A sentence of a page is a definition, so its pin is the theorem that proves it: `theorem x : Sentence`, or the bundle that has it.
# Findings to verdicts: EQUAL and STRONGER count as fine only if nothing older is left: a row that was weaker than the first version before
# stays WEAKER while that reason applies, also in part, and so does a row that rests on a proof that is only on a branch. A change by design is
# WEAKER, too: the old guarantee is not there. INTERNAL: a rule about the old code's inside.
def _provers():
    by_def = {}
    for d in ix.full.values():
        m = re.match(r"(?:@\[[^\]]*\]\s*)*(?:protected )?(?:theorem|lemma)\s+\S+\s*:\s*([A-Za-z_][\w.']*)\s*$", d["stmt"].strip())
        if not m:
            continue
        keys = ix.tclosure(d)
        for k in keys:
            by_def.setdefault(k, []).append((len(keys), d["name"]))
    return {k: min(v)[1] for k, v in by_def.items()}


# The names that changed in ad5a115 (see there), and the folder that moved with them.
_NEW = {"Insurance": "BufferPools", "ShareInsurance": "ShareCrossMarginBuffer", "ShareBuffer": "ShareBankruptcyBuffer",
        "Buffer": "BankruptcyBuffer", "Insurers": "CrossMarginTotal",
        "insuranceNeverFalls": "crossMarginBufferNeverFalls", "bufferFallsOnlyByLosses": "bankruptcyBufferFallsOnlyByLosses",
        "bufferNeverFallsOtherwise": "bankruptcyBufferNeverFallsOtherwise",
        "bufferPaysOnlyPriceRisk_holds": "bankruptcyBufferPaysOnlyPriceRisk_holds",
        "insuranceFallsOnlyByItsKey_holds": "crossMarginBufferFallsOnlyByItsKey_holds",
        "lentInsuranceComesBack_holds": "lentCrossMarginBufferComesBack_holds",
        "InsuranceFallsOnlyByItsKey": "CrossMarginBufferFallsOnlyByItsKey", "BufferPaysOnlyPriceRisk": "BankruptcyBufferPaysOnlyPriceRisk",
        "LentInsuranceComesBack": "LentCrossMarginBufferComesBack", "InsuranceNeverFalls": "CrossMarginBufferNeverFalls",
        "BufferFallsOnlyByLosses": "BankruptcyBufferFallsOnlyByLosses",
        "BufferNeverFallsOtherwise": "BankruptcyBufferNeverFallsOtherwise"}


def _renamed(n):
    kind, name = ("def:", n[4:]) if n.startswith("def:") else ("", n)
    return kind + ".".join(_NEW.get(c, c) for c in name.split("."))


def _renamed_file(f):
    return (f.replace("Percolator/Insurance/Audit/Insurance", "Percolator/BufferPools/Audit/BufferPools")
            .replace("Percolator/Insurance/", "Percolator/BufferPools/"))


def _port_rows():
    provers, unproved = _provers(), []
    for line in open(os.path.join(HERE, "rows-5b6d71e.tsv"), encoding="utf-8"):
        old, _, finding, cited, why = line.rstrip("\n").split("\t")
        news = []
        for c in (x.strip() for x in cited.split(";")):
            if c in ("", "none"):
                continue
            name, loc = c.rsplit(" ", 1)
            name = _renamed(name)
            f, short = _renamed_file(loc.split(":")[0]), name.split(".")[-1]
            t = [d for d in ix.full.values() if d["file"] == f and d["name"].endswith("." + name)]
            q = [d for d in ix.dshort.get(short, []) if d["file"] == f and d["name"].endswith("." + name)]
            n = t[0]["name"] if t else next((provers[d["key"]] for d in q if d["key"] in provers), None)
            if name == "marginNeeded":  # a formula: pin it, not the smallest theorem that happens to use it
                n = None
            if n is None and len(q) == 1:
                n = "def:" + q[0]["key"]
            if n is None:
                unproved.append((old, c))
            elif n not in news:
                news.append(n)
        if finding == "LOST":
            verdict = "LOST"
        elif finding in ("WEAKER", "CHANGED-DESIGN") or "still applies" in why or "branch" in why:
            verdict = "WEAKER"
        else:
            verdict = {"EQUAL": "EQUIVALENT", "STRONGER": "STRONGER", "INTERNAL": "MODEL-DROPPED"}[finding]
        add(old, news, verdict, f"5b6d71e ({finding}): {why} By: {cited}")
    for u in unproved:
        print("no theorem found for", *u)


_port_rows()

# ---------------- cc5af0b (builds of 8c7f36a and cc5af0b: 36/36 certified, PROOF-EXIT=0, no sorryAx). 56 rows were flagged, all read.
# 1. Most hang on a definition that says the same: `Book`, which nothing used, is gone; the records of Reward and of the oracle adapter lost
#    fields that nothing read; new bytes. Read with the commits: the trade page (exact premium average, trades in cut markets, stronger), the
#    crank pages (what a crank asks of Core, who can sign, stronger), ClaimNeverStuck (one assumption less). No verdict changed: pinned again.
# 2. Theorems that only wrapped sentences of the pages were deleted (38db3c4, ad29c40): the rows name the sentences now.
# 3. Restored: the value of a share over histories of both programs (ShareValue), and that an allowed withdrawal succeeds with the real Core.
# The pin of EwmaOracle in TypedCertifiedIndex is old at this commit (49a28e5a; the source gives 8baac0bf, certified, twice the same).
_G, _I = "Percolator.Governance.Proofs.", "Percolator.Insurance.Proofs."
_now = lambda old, news, verdict, why: _again(old, news, verdict, why, "cc5af0b")
_now("TypedCertifiedLimitMatcher.certified_limitMatcher_cancel_clears_slot", ["def:Percolator.LimitBook.Audit.Cancel.Effect", V + "TypedCertifiedLimitBook.entry_ok_iff"],
     None, "the wrapper is gone; Cancel.Effect says what a cancel does to the book")
_now("TypedCertifiedMatcher.certified_matcher_config_requires_authority", ["Percolator.PropAmm.Proofs.exactlyWhenAllowed"], None,
     "the wrapper is gone; UpdateExactlyWhenAllowed says it for every real transaction")
_now("TypedCertifiedMatcher.certified_matcher_quote_bounds", ["Percolator.PropAmm.Proofs.quoteEffect", "def:Percolator.PropAmm.Audit.Quote.price"], None,
     "the wrapper is gone; QuoteEffect gives the exact price and quantity")
_now("TypedCertifiedLimitMatcher.entry_ok_iff", [V + "TypedCertifiedLimitBook.entry_ok_iff"], None, "glue, now in TypedCertifiedLimitBook")
_now("TypedCertifiedMatcher.entry_ok_iff", [V + "TypedCertifiedPropAmm.entry_ok_iff"], None, "glue, now in TypedCertifiedPropAmm")
_now("TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound", [V + "TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound",
     "Percolator.Oracles.Proofs.AdapterCrankProgram.cranked"], None,
     "AdapterOldPromises is gone; Cranked itself says that the accounts are this adapter, the market it names and that market's program")
_now("TypedCertifiedOracleAdapter.certified_oracleAdapter_init_sound", [V + "TypedCertifiedOracleAdapter.certified_oracleAdapter_init_sound",
     "Percolator.Oracles.Proofs.AdapterInit.effect"], None,
     "AdapterOldPromises is gone; AdapterInit.Effect gives the whole record, with the feed and the market. The record no longer stores the authority, only its bump")
_now("TypedModuleMathAndIns.first_ins_deposit_locks_donation", [_I + "DepositPromises.only_rounding", _I + "DepositArrives.moneyArrives"], None,
     "InsFirstDeposit is gone; Deposit.OnlyRoundingIsLost says it of the program: the first deposit is worth 1000 less than was paid, whatever cash was there before")
_now("TypedGovernanceSpecs.gov_participation_risk_free", [_G + "OpenRealm.whoCan", _G + "OpenRealm.effect", _G + "Propose.whoCan", _G + "Propose.effect",
     _G + "Vote.vote_onlyIf", _G + "Vote.vote_effect", _G + "Decide.finalize_whoCan", _G + "Decide.finalize_effect", _G + "Lock.lock_effect", _G + "Lock.unlock_effect"],
     None, "the theorem was exactly these ten sentences")
_now("TypedIncentivesSpecs.incentives_claimEpoch_strictly_bounded", ["Percolator.Incentives.claim_onlyIf", "Percolator.Incentives.claim_effect"],
     None, "the theorem was exactly these two sentences")
_now("TypedCompanionStrengthened.limitMatcher_oco_sync_reduces_sibling", ["def:Percolator.LimitBook.Audit.filled"], None,
     "the wrapper is gone; `filled` is the page's own rule: the linked order of the same market loses min(fill, its size), and at 0 it is inactive")
add(V + "TypedGovernanceSpecs.gov_escrow_solvency_trace", ["theVaultHoldsEveryStake"], "EQUIVALENT",
     "cc5af0b review: the old wrapper is gone; TheVaultHoldsEveryStake: on every reached chain the one vault of a realm holds at least the coins of all its escrows, and only the realm's authority moves them")
_now("TypedRewardOpenWitnessFull.openRewardDbTrace_full_lifecycle_witness", ["Percolator.Reward.Proofs.HistoryWitness.premisesTogether", "Percolator.Reward.Proofs.ClaimArrivesWitness.premisesHold"],
     "WEAKER", "one connected example now goes from nothing over the bids and the settlement to two paid claims; still gone: the same row with fees that come from trades in the real Core")
_IV = [_I + "ShareInsurance.insuranceNeverFalls", _I + "ShareInsurance.resolvedNeverFalls", _I + "ShareLoan.resolvingLosesTheLoan"]
_BV = [_I + "ShareBuffer.bufferFallsOnlyByLosses", _I + "ShareBuffer.bufferNeverFallsOtherwise"]
_ST = [_I + "WithdrawPromises.othersDoNotLose", _I + "DepositPromises.only_rounding"]
_now("TypedBufferNavAndBounty.insPoolTrace_nav_nondecreasing", _IV, "EQUIVALENT",
     "InsPoolNav, about a model, is gone; InsuranceNeverFalls says it of the two real programs, over any history while the market is not resolved")
_now("TypedWithdrawQueueNi.protected_payout_never_shrinks", _ST + _IV + _BV, "EQUIVALENT",
     "InsPoolRuns, about a model, is gone. Of the real program: no deposit and no withdrawal of others lowers the cash of one share, step by step, and requests and cancels change neither. "
     "As before, lending and losses can lower a payout")
_now("TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace", _IV + _ST, "EQUIVALENT",
     "RESTORED: the value of an insurance share over histories in which both real programs run (ShareValue 1 to 3)")
_now("TypedCorePoolNavComplete.compiled_core_and_pool_trace_nav", _IV + _BV + _ST, "EQUIVALENT",
     "RESTORED: ShareValue 1 to 5 over joint histories, for both kinds of pool. The old running sums of what went in and out of the buffer were counters of the model; now each step is bounded by "
     "what broke positions lost")
_now("TypedBufferNavAndBounty.combinedBufTrace_refines_bufferTrace", _BV + _ST, "EQUIVALENT",
     "RESTORED: a buffer share falls in a step only by what broke positions lost, and over a history without such a payment never")
_now("TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace", _IV + _BV + [_I + "History.myReceiptStaysMine", _I + "History.sharesAreCovered"], "EQUIVALENT",
     "RESTORED: my receipt stays, all receipts are covered, and the value of a share does not fall over a joint history. The bound with the lending limit follows from "
     "InsuranceNeverFalls and LendsOnlyUpToTheLimit and is not written out")
for _n in ("TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_buffer_payment_exists", "TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_insurance_payment_exists",
           "TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end", "TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end", "TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end",
           "TypedInsWithdrawPayment.handleWithdrawK_payment_exists", "TypedInsWithdrawExists.handleWithdrawK_exists",
           "TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists", "TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists"):
    _now(_n, [_I + "WithdrawRealCore.succeeds", _I + "WithdrawArrives.payoutArrives", _I + "WithdrawPromises.othersDoNotLose"], "EQUIVALENT",
         "RESTORED: Withdraw.SucceedsWithTheRealCore: facts about the accounts are enough again (CoreWouldPay). ASSUMED about Solana: a call of the real Core that would succeed does succeed; compute "
         "units and call depth are not covered. By design a withdrawal of a payout of 0 is refused (Forfeit)")

# --- 63a198e: OnlyItSigns has one definition for all pages, the reward record holds its lowest rate, trade 11b says more; the sentences pinned above are otherwise the same
_now("TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace", _IV + _BV + [_I + "History.myReceiptStaysMine", _I + "History.sharesAreCovered", _I + "ShareFloor.cashStaysAboveTheLimit"], "EQUIVALENT",
     "RESTORED: my receipt stays, all receipts are covered, and the value of a share does not fall over a joint history. The bound with the lending limit is now a sentence of its own (63a198e): "
     "the cash behind a share falls only down to the part that the market may not lend")

# --- 69c40ab (our build: 36/36 certified, PROOF-EXIT=0, no sorryAx): the Audit pages of Reward, Incentives and Insurance say each thing once; 24 rows flagged, all read, no verdict changed.
# 22 hang on Insurance sentences with the same content in fewer words (`Shown`, `Untouched`, OthersDoNotLose is a theorem in Proofs, Cancel is on
# the page of Request). 2 hang on MintsAreUsable of Reward, which is now the field `mints` of the one condition `Allowed`.
_now("TypedShareLedgerOps.ins_cancel_effect", [_I + "CancelPromises.request_is_gone", _I + "CancelPromises.nothing_else"], "EQUIVALENT",
     "The exact result of a cancellation: Cancel.RequestIsGone and Cancel.NothingElse, now in Audit/InsuranceRequest.lean")
for _n in ("TypedRewardSinkReachable.completeRewardDbTrace_settleEpoch_liveness_wsol_sink", "TypedRewardAccountDbOpPres.verifiedRewardDbTrace_settleEpoch_liveness_wsol_sink"):
    _now(_n, ["Percolator.Reward.Proofs.SettleEpoch.burnsTheBids", "Percolator.Reward.Proofs.InitReward.onlyIf"], "WEAKER",
         "CHANGED-DESIGN: bids are always burned; the way of sending wrapped SOL bids to a sink is gone, and such a reward cannot be set up (InitReward.OnlyIf, field `mints`)")

# These rows found their theorems through the place of a sentence on its page. The sentences moved, the theorems are the same.
_CX, _WO = [_I + "CancelPromises.request_is_gone"], [_I + "WithdrawPromises.othersDoNotLose"]
for _n, _news in {
    "TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end": [_I + "WithdrawAfterRequest.leadsOut", "def:Percolator.Insurance.Audit.Withdraw.CoreAccepts", _I + "WithdrawArrives.payoutArrives"],
    "TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot": _CX,
    "TypedInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot": _CX,
    "TypedInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep": [_I + "WithdrawPromises.poolHasFewer"] + _WO + [_I + "WithdrawArrives.payoutArrives"],
    "TypedInsuranceSpecs.withdraw_cash_only_preserves_both": _WO,
    "TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay": [_I + "RequestPromises.only_and_always", "def:Percolator.Insurance.Audit.Request.Allowed"],
    "TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap": [_I + "RequestPromises.only_and_always", _I + "ExitExamples.forfeit_promises", _I + "ForfeitPromises.request_or_forfeit"],
    "TypedCancelRequeue.ins_cancel_request_exists": [_I + "CancelPromises.only_and_always", _I + "RequestPromises.only_and_always"],
    "TypedInsCancelExists.ins_cancel_dispatch_exists": [_I + "CancelPromises.only_and_always"] + _CX,
    "TypedCancelRequeue.ins_cancel_requeue_cap_growth": [_I + "RequestPromises.is_queued"] + _CX,
}.items():
    _now(_n, _news, None, "69c40ab: the same theorems; their sentences moved to another page or into Proofs")

# --- 10cc481 (our build: 36/36 certified, PROOF-EXIT=0, no sorryAx, every pin equal): 12 rows flagged, all read, no verdict changed. One hangs on
# the corrected hash of EwmaOracle, the others on Core's words that got one name (`marketAt`, `OnlySums`, `CountsFollow`).

# --- 743f549 (our build: 36/36 certified, PROOF-EXIT=0, no sorryAx, every pin equal): 49 rows flagged, all read, no verdict changed. Headline and Never kept their words; most rows hang on Core's program (funding in
# index units) or on `CoversFiveMoves`. The rows of both oracles got stricter: the market is held by its DEX and number too. Four rows name another
# theorem, because sentences that follow from others left the pages.
_CR = "Percolator.Core.Audit.Resolve."
for _n in ["TypedTradeAndLiqSpecs.handleClaimResolved_spec", "TypedWindDownAndLiveness.op17_claimResolved_constructive"]:
    _now(_n, [_CR + "claim_onlyIf", _CR + "claim_works", _CR + "claim_effect"], None,
         "743f549: paid once follows: a claim empties the place (claim_effect) and needs a taken one (claim_onlyIf)")
_now("TypedVaultSpecs.handleDepositCollateral_spec", ["Percolator.Core.Audit.PayIn.goalGetsIt", "Percolator.Core.Audit.PayIn.theMoneyIsThere"], None,
     "743f549: the same sentence, now a lemma in Proofs")
_now("TypedMarketSumsTrace.programAgaveTrace_preserves_fullInv", ["Percolator.Core.Proofs.Never.staysSane", "Percolator.Core.Proofs.Never.countsAreExact",
     "Percolator.Core.Audit.PotPayout.staysSane"], None, "743f549: Op 21 is now the third pot of PotPayout")

# --- be2b9f3 (our build: 36/36 certified, PROOF-EXIT=0, no sorryAx, every pin equal): the adapter's Record, Crank and History pages were written again. One row flagged; every old sentence read against the new pages.
_now("TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound", [V + "TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound",
     "Percolator.Oracles.Proofs.AdapterCrankPromises.whoCan"], None,
     "be2b9f3: the theorem itself now carries the promises of the whole call; WhoCan says that the accounts are this adapter, its market and that market's Core")

# --- 8743849, pinned at 38baba9 (our build: 36/36 certified, PROOF-EXIT=0, no sorryAx, every pin equal): six rows flagged, all read, no verdict changed. Headline 0b says for every operation what ten sentences on seven pages said for some;
# only for Op 13 it asks that every DEX is sane before.
_now("TypedMarketSumsTrace.programAgaveTrace_preserves_fullInv", ["Percolator.Core.Proofs.Never.staysSane", "Percolator.Core.Proofs.Never.countsAreExact",
     "Percolator.Core.Proofs.EveryDex.keepsSane"], None, "8743849: Headline 0b, for every operation")

# --- 8801de4: six rows flagged, all read, no verdict changed: Cranks uses the shared Fits, MarketAt and PortfolioAt, and `Transferred` says what
# PayIn said twice. One citation by line had moved.
_now("TypedTradeAndLiqSpecs.checkAllLegsFreshLoop_snapshot", ["Percolator.Core.Proofs.TradeSignedWorks.promises",
     "Percolator.Core.Proofs.TradeSignedWorks.tradingWorks"], None, "8801de4: the same theorems")

# --- 4c8c69a: six limit book rows flagged, all read. The book quotes nothing at an old price or in a winddown (#430), so one promise is narrower on
# purpose. The option NOT_IN_RAMP is gone, FIRED is bit 16 now; the other five say the same.
_now("TypedCompanionStrengthened.tryFillOrderSlot_latched_stop_fills_after_retrace", ["Percolator.LimitBook.Proofs.quoteWorks",
     "Percolator.LimitBook.Proofs.marketOrderPrice"], "WEAKER", "4c8c69a (CHANGED-DESIGN): a triggered order still trades after the price goes "
     "back, but no longer at an old price or in a winddown, where a loser could close against it and leave with the money (#430)")

# --- 44bdab2: one row more; the page leaves "the vault holds what the DEX owes" to Headline 0, the promise is the same.
_now("TypedTradeAndLiqSpecs.handleClearDeadLeg_spec", ["Percolator.Core.Proofs.ClearPosition.closesOnePosition",
     "Percolator.Core.Proofs.ClearPosition.itWorks"], None, "44bdab2: the same theorems")

# --- b66c189: eight insurance rows more, read, no verdict changed: `Deposit.Allowed` also refuses a deposit while a share is worth less than a
# thousandth of a unit (#431). The sentences about the value of a share are the same, over fewer possible deposits.

# --- 1716eb6: two rows more (Trade): "the money is there" and "the DEX stays sane" are in Headline 0 and 0b now, no verdict changed.
# --- fc8d064: the EWMA pages are written anew (912 lines to 568), every old sentence compared with the new ones, nothing lost.
_now("TypedCertifiedEwmaOracle.certified_ewmaOracle_crank_sound", ["Percolator.Verify.TypedCertifiedEwmaOracle.certified_ewmaOracle_crank_sound",
     "Percolator.Oracles.Proofs.EwmaCrankReal.promises"], None, "fc8d064: the page is one now: who can crank, the price, the call to Core, the record")

# --- 5ac92ec: three rows read again, no verdict changed: the sentences about every history got one more, "everybody can leave", and the DEX
# names the one address of its vault along every history (#428). Nothing was taken away.

# --- 6abb8cd: 46 rows read again, no verdict changed (#406). The market's premium average is counted in parts of 10^12 instead of 10^6, so the
# limit in `Limits` (a premium of 100%, either way) is the same in the new unit, and every sentence that speaks of a sane DEX reaches it.
# The EWMA page gained `CranksAddUp`; its drift is due by phase, and `InRange` names the largest horizon, which Init asks for.

# --- a09b1fb: 18 rows read again, no verdict changed.
# Insurance (#441): `IsMarketOf` also compares the DEX, so Deposit, RequestWithdraw and Withdraw refuse a market made anew on another DEX, and a
# receipt of the old one can always be forfeited. Every history sentence reaches that word.
# EwmaOracle: the terminal mode is out (Op 2, the settled price, its feed), with its sentences: no row of this ledger was about it. Crank: the
# last good price is the mark that the market got (#432), and without a good feed the mark drifts for at most `maxDrift` slots (#435).
# OracleAdapter: only the hash of its file changed (same source, same size, certified anew).

# --- 7d9ae0f: 39 rows read again, no verdict changed.
# Core: Trade, TradeWithMatcher and Takeover run their step with lean-svm's `inPlace` (new hash and size in the certificate rows); the second-pass
# proofs that went were about the hand-written copies. `Replied`, `Ran` and `Works` stand in another file of lean-svm, word for word the same.
# HistoryKit, HistoryEffect and ChecksInside moved to lean-svm: the statements are the same; only helpers for examples are gone. No page's words use them.
# Insurance: the payout of a withdrawal is a function of its own (`payoutOf`), the same formula; `ShareValue` has two more sentences (8 and 9).
# Reward: a new page (`EveryBidderPaid`, #437). It replaces no row yet.

# --- fd09670: 49 rows read again, no verdict changed.
# Core and Reward: Op 21 has its accounts in the order of Ops 9 and 25, so `PotPayout` says one list for the three; the checks are the same.
# Core's request to a matcher has no `cut` flag any more (no matcher read it), and the maker's side is one byte earlier: order book, PropAmm and
# TradeWithMatcher rows. New hashes of Core, Reward and the order book.
# Core `Exit` has `EverybodyLeavesADeadMarket` (#429) and Insurance `ShareValue` has 10, `EverybodyLeavesThePool` (#443): new sentences, no row replaced.

# --- 243446e: 44 rows read again, no verdict changed. No row's own statement text changed.
# Core Op 4 keeps the remainder of a price step for each side (`remLong`, `remShort`), so a move and the same move back cancel (#440): a new
# sentence, `Price.DownAndUpCancel`. The market record has 440 bytes, so all that reads it has a new hash: Core, both oracles, Insurance,
# Reward and the order book. `OnlyMarketCounters` lists the two new counters. Takeover shares the trade's parts, same behaviour.

# --- 9bef7ea: 4 rows read again, no verdict changed.
# Core `Headline` 1a and 2a hold for a portfolio with a matcher too, in every call but its own matcher's trade (`CallWithout`, #446): stronger.
# `HistorySentences` has two more: 4g `AllUpToDateOwesNoGain` (#444, first half) and 1b `CoveredByGains` (#445). No program has a new hash.

# --- 9a52d72: 42 rows read again, no verdict changed.
# Core pays a gain in part when the market cannot pay all that it owes (#398), so Core has a new hash and `PortfolioText.GainsPaidOrKept` pays more
# than before, never less; insurance is still lent only to pay in full. All history rows of Core, Insurance and Reward speak of that Core.
# `Positions.UpToDate` is stricter: a gain is unpaid only if nothing of it can be paid now (it implies the old one). As a premise (Takeover, Trade,
# 4g) that asks more, but a refresh, which anybody may do, still reaches it (`upToDateAfterwards`). Oracle rows: only the shared Core changed.

# --- 288d479: 3 rows read again, no verdict changed.
# `HistorySentences` has one more, 4h `OneStepPerUpdate` (#444): each price update costs the buffer at most one step of the market's larger side.
# The sentence that a refresh every 3 updates keeps the buffer whole was only in a page's text, and it is gone. No program has a new hash.

# --- 0228730: 53 rows read again, no verdict changed.
# Core computes the funding itself, from the premium of its trades (#412): Op 4 carries only the price, the market record has 456 bytes
# (`premiumSlot`, `fundingOwed`) and the adapter's 464, so all that reads them has a new hash. `Price.Works` and `Price.Effect` now assume that the
# market is within `Positions.Limits`; every market that Core made is (`staysSane`), so nothing is lost for a market that can exist.
# New is `Price.UpdatesAddUp`. The sentences of Insurance and Reward are the same.
# One row found a theorem by its line, and another one every time the page moved. It names its own now.
_now("TypedResolveWinnerHaircut.resolve_winner_haircut_bound", ["Percolator.Core.Audit.Resolve.resolve_effect",
     "def:Percolator.Core.Audit.Resolve.ResolveCall.resolved"], None, "0228730: the payout ratio is given exactly: the pool, at most all gains")

# --- a7c2357: 3 rows read again, no verdict changed. All are about the EWMA oracle (#449).
# A crank with a good feed moves the last good price only as far as it must to lie between the new mark and the feed, so outages with a flat feed
# between them keep the same band (`FlatFeedStays`, new). Our build of that program is reproducible but not the pinned file (53,920 bytes, pinned
# 53,728); the other eight are the pinned ones.

# --- d78e2db: 9 rows read again, no verdict changed. The pin of lean-svm moved to f50fefdb (one handler form, lean-svm#210), so Core, the oracle
# adapter and the EWMA oracle have new files, sizes and hashes; no sentence and no program text changed. Our build gives all nine pinned files.

# --- 0db9803: 8 rows read again, no verdict changed. Insurance `Withdraw` is one declared handler with its call to Core as `after` (lean-svm#210):
# the same checks, amounts and writes in the same order, and no page of promises changed. The pinned files are the same.

# --- 4bad343: 1 row read again, no verdict changed. The same for Incentives `Claim` with its mint.

# --- c3a8d75: 15 rows read again. A reward can take its bids in wrapped SOL (#451): `SettleEpoch` unwraps them to the incinerator, where the other
# bid tokens are burned as before. For those the sentences say the same, `EscrowHoldsBids` more. The two rows about the old sink have their promise back.
_RH = "Percolator.Reward.Proofs.History."
for _n in ("TypedRewardSinkReachable.completeRewardDbTrace_settleEpoch_liveness_wsol_sink", "TypedRewardAccountDbOpPres.verifiedRewardDbTrace_settleEpoch_liveness_wsol_sink"):
    _now(_n, [_RH + "neverStuck", _RH + "solBidsLeave", "Percolator.Reward.Proofs.SettleEpoch.tokensAreBurned"], "EQUIVALENT",
         "c3a8d75: wrapped SOL bids are back, sent to the incinerator. NeverStuck: over every history such an epoch settles; SolBidsLeave: exactly the bids leave the escrow as SOL. "
         "The place they go to is fixed now, and assumed to have room")

# --- 196887d: 13 rows read again, no verdict changed. The reward's config lost a field that no handler read (the token program is a constant):
# 336 bytes, the same checks and amounts, and the sentences of History are the same.

# --- a6663ee: 1 row read again, no verdict changed. Incentives: opening a pool makes a planned weight that is due the target's weight and gives back
# what a cut no longer holds (#411, `OpenPool.Settles`). The claim of the row is the same.

# --- 46d7d24: 13 rows read again, no verdict changed. Reward `StartEpoch` and `SettleEpoch` are one declared handler each with their call as `after`
# (lean-svm#210): the same checks, amounts and calls, no page changed, and our build gives the same file.

# 54c7ebe (#454): the PropAMM also takes the real price. Four rows read again, verdicts kept: an update still needs the
# owner's signature, and QuoteEffect still gives the exact price and quantity. The price is now the worse of mark and noted
# price for the taker, moved by the spread and the age part, and it is refused outside the band instead of cut to it.
_now("TypedCompanionStrengthened.matcher_match_binds_allowed_and_notional_spread", ["Percolator.PropAmm.Proofs.quoteExactlyWhenAllowed",
     "Percolator.PropAmm.Proofs.quoteEffect", "def:Percolator.PropAmm.Audit.Quote.half", "def:Percolator.PropAmm.Audit.Quote.distance",
     "def:Percolator.PropAmm.Audit.Quote.price"], None, "the exact price with the exact discount; now also never better than the real price")
# --- 8b22ba2: 48 rows read again, no verdict changed. All changes come from lean-svm e90914b, whose model now says more:
# * a token account can be frozen. `VaultUsable` is `VaultIsThere`, so that the vault covers what is owed also holds for a frozen vault; the
#   sentences that money arrives ask that it is not frozen now (before, the model had no freezing at all).
# * `OnlyItSigns` also says that the address is neither the System program nor the incinerator; true of every derived address.
# * a history starts on a chain without accounts that have no lamports (`StartsNew`); a callee sees its caller's clock and rent.
# * Reward: what was silent in the model is now assumed by name: no multisig at the authority address (`AuthorityAlone`), and for wrapped SOL
#   a rent minimum that does not rise above the one at the setup (`SolRent`).
# New on the page: `PropAmmWithCore.NeverWorseThanTheRealPrice` (#454).
# --- 5c18ef8: rows of the PropAMM, the limit book and the two oracles read again, no verdict changed. 5ff47fa, 6a0c65f and 5c18ef8 (lean-svm#251)
# move the code to read into Impl and the compiled steps apart; compared line by line, the same code. PropAMM and limit book clear unused fields
# with the SDK's `putZeroWords`. New bytes: PropAMM, limit book, oracle adapter, EWMA oracle. Round 17 runs the bytes of 8b22ba2.
# --- f6b6e92: rows of the reward program read again, no verdict changed. The entries moved to Percolator.RewardModule (lean-svm#251), compared line
# by line; `wrappedSol` is the SDK's `nativeMintPubkey`, made of the same four words. New bytes for the reward program only.
# --- 86ecaae: 40 rows read again, no verdict changed. The entries of governance, incentives and Core moved to their Program modules (lean-svm#251),
# compared line by line; the eight places are asked through the SDK's `Query.shared` and the unused words of a new portfolio are cleared with
# `putZeroWords`. No handler and no promise changed. New bytes for Core: round 17 runs the bytes of 8b22ba2.
# --- 19ed297: 11 rows of the reward program and governance read again, no verdict changed (lean-svm 08d64ff0, #477). Stronger: a realm's vault is
# never frozen, and NeverStuck and BidsInOrder no longer assume that the escrow is not frozen or that the target mint is live with lamports; it is
# proved along the history. In return Reward's `Backed` starts, as `Reached` does, on a chain where every account has lamports, as on Solana.
# --- 5bf0b33: 3 rows read again, no verdict changed. They name the list of Core's sentences over histories, which has one more: Headline 4i,
# AQuickKeeperSavesTheBuffer (#450). No other sentence and no program changed.
# --- 20aab80: 5 rows read again, verdicts kept (lean-svm f047c161). The certified ELF theorems of Core, governance, insurance and incentives take
# one premise more, `EndAccepted`: Solana accepts the owners and lengths that the run leaves (lean-svm#180, #209). The model's steps now ask it,
# and these theorems start from a run of the program alone. Each statement is otherwise unchanged. No run that lands on chain is excluded.
# --- 8c08a6a: 21 rows read again (6a10bd1 deleted every Percolator/Verify/TypedCertified*.lean: no theorem here ties a promise to the program bytes;
# that is lean-svm#173, by the owner's decision that the byte proof belongs in lean-svm). The sentences of the Lean programs that stand are named.
_GONE = "8c08a6a: the theorem about the certified ELF is deleted (6a10bd1); "
for _o, _n in (
        ("TypedCertifiedCore.certified_core_chain_step_preserves_globalInv", ["Percolator.Core.Proofs.Never.staysSane", "Percolator.Core.Proofs.Never.recordsFollowTheVault"]),
        ("TypedCertifiedEwmaOracle.certified_ewmaOracle_crank_sound", ["Percolator.Oracles.Proofs.EwmaCrankReal.promises"]),
        ("TypedCertifiedEwmaOracle.certified_ewmaOracle_init_pins_authorities", ["Percolator.Oracles.Proofs.EwmaInit.whoCan", "Percolator.Oracles.Proofs.EwmaInit.effect"]),
        ("TypedCertifiedLimitMatcher.certified_limitMatcher_cancel_clears_slot", ["def:Percolator.LimitBook.Audit.Cancel.Effect", "Percolator.LimitBook.Proofs.cancel_both"]),
        ("TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound", ["Percolator.Oracles.Proofs.AdapterCrankPromises.whoCan"]),
        ("TypedCertifiedOracleAdapter.certified_oracleAdapter_init_sound", ["Percolator.Oracles.Proofs.AdapterInit.effect"]),
        ("TypedCertifiedRewardModule.certified_rewardModule_claim_payment_exists", ["Percolator.Reward.Proofs.ClaimQuote.works", "Percolator.Reward.Proofs.ClaimQuote.tokensArrive"])):
    add(_o, _n, "WEAKER", _GONE + "the sentence holds of the Lean program only")
for _o in ("TypedCertifiedCore.certified_core_refines_dispatch_ok", "TypedCertifiedCore.certified_core_refines_dispatch_err"):
    add(_o, [], "LOST", _GONE + "the row was the step from the Lean program to the bytes itself (lean-svm#173)")
add("TypedEntrypointDispatch.core_entrypoint_protocol", ["Percolator.Core.Proofs.Never.staysSane", "Percolator.Core.Proofs.Never.recordsFollowTheVault"],
    "EQUIVALENT", "8c08a6a: speaks of the Lean program; the bundle `historySentences` went with the certified file, the sentences it collected stand")
for _o in ("TypedCertifiedCore.entry_ok_iff", "TypedCertifiedEwmaOracle.entry_ok_iff", "TypedCertifiedGovernanceModule.entry_ok_iff",
           "TypedCertifiedIncentivesModule.entry_ok_iff", "TypedCertifiedInsuranceModule.entry_ok_iff", "TypedCertifiedLimitMatcher.entry_ok_iff",
           "TypedCertifiedMatcher.entry_ok_iff", "TypedCertifiedOracleAdapter.entry_ok_iff", "TypedCertifiedRewardModule.entry_ok_iff",
           "TypedEntrypointDispatch.entry_ok_iff", "TypedChainComposition.typed_of_exec"):
    add(_o, [], "MODEL-DROPPED", "8c08a6a: internal step between a run and a proof, no user promise; deleted with the certified files (6a10bd1)")
# --- 26b0e06: 34 rows read again, verdicts kept. No sentence that they name changed. Definitions below them did: the offer loops of a trade and a
# takeover step with `AccountView.nextPassed`, which checks the account's address first (1eb77f72), and the unused `entrypoint` wrappers went (0018c520).
# --- d0ba6ef (#502, closes #478): 35 rows read again, verdicts kept. The market record has a new last word, the slot in which its wind-down started, so
# every sentence about a whole market has a new definition below it. In content: Op 9 is refused where the market needs the insurance for the gains it
# owes (`PotPayout.onlyIf` asks for more, `onlyThisPotPays` as before), Op 14 also writes that slot (`Cranks.windDown_effect`), Op 16 waits one slot.
# --- cf82a21 (#503, closes #485): 34 rows read again, verdicts kept. The market record has a new last word, the share of the open positions' worth that
# the buffer's key cannot take out, so every sentence about a whole market has a new definition below it. In content: Op 25 is refused where the open
# positions ask for the buffer (`PotPayout.onlyIf` asks for more, for the buffer only), Op 2 takes the share. No cited sentence got a new premise.
# --- abe5eed (#504, closes #457): 46 rows read again, verdicts kept. Op 12 also closes positions with a thin lock, Op 27 closes a portfolio that a
# bankruptcy emptied, and paying in or taking out clears that mark, so most sentences about the whole program have a new definition below them. No cited
# sentence got a new premise. Weaker, but cited by none of these rows: the ways out (`Exit`: a broke trader may lose thin locks too) and `Never` 3.
# --- 4d1542f (#505, closes #456): 1 row read again, verdict kept. A veto's bar shrinks with coins burned before it, which is a new definition below
# `History.theVaultHoldsEveryStake`; the sentence itself (the vault holds every stake) is as before.
# --- ad5a115: 99 rows read again, verdicts kept. The commit only renames: the insurance is called cross-margin buffer, the buffer bankruptcy buffer,
# and the module Insurance is BufferPools. Checked token by token without comments: in the programs and the promises every old name has one new name
# and no two share one, and nothing else differs. The rows above keep the old names; `_renamed` carries them over, one part of a name at a time.
# --- 0c69855 (#506, closes #481): 34 rows read again, verdicts kept. A bankruptcy ends a market only if its bankruptcy buffer is empty; with too few
# contracts left everybody in it is out at the last price instead. In content: Op 25 is refused while a side has units and no contract
# (`PotPayout.onlyIf` asks for more, for the bankruptcy buffer only). The other cited sentences only have new definitions below them.
# --- c1b0574 (#511, closes #460; #509, closes #458; #510, closes #464): 35 rows read again, verdicts kept. In content: the amount 2^64 - 1 of Op 7
# takes out all the free money, also when that is none (`WithdrawCollateral`: what leaves is `amount`, the instruction's word or the free money; the
# same signer and the same margin stay asked), and an adapter has no after-hours mode, so Init takes 100 bytes and its record is a field shorter
# (`AdapterInit.effect`). The other cited sentences keep their text and only have the new withdrawal below them.
# --- 239bb9d (#512, closes #497): 1 row read again, verdict kept. The EWMA crank refuses one case more: at a mark and a last good price of $0.01 only a
# good feed of $0.01 or more is taken (`EwmaCrank.UnderAPenny`), so that such a market goes old and can be wound down. What is said of a crank that is
# taken stays.
# --- 5247fa8 (#513, closes #501): 2 rows read again, verdicts kept. A vote now locks the coins for one whole voting period from the slot of the vote
# (`Vote.Effect`), which is at least until voting ends (`VotedCoinsStay`), and a proposal that has passed takes no more votes. The coins still stay in
# the escrow. `TheVaultHoldsEveryStake` is word for word the same and only follows a definition.
# --- 8935543 (#514, closes #459; #515, closes #486; #516, closes #467): 37 rows read again, verdicts kept. In content:
# - A receipt of a buffer pool holds the slot of the request, not the end of the waiting time; `Withdraw.Due` adds the pool's waiting time. That is
#   written once, by InitPool, and is a seed of the pool's address, so the end is as fixed as before. The two rows about it name `Due` too.
# - A deposit into a pool: the limit on the price of a share is exact now, and the DEX account is only read.
# - Reward: the quote that is rolled over is no number in the record any more. It is what the vault holds and nobody is owed, and
#   `SellsOnlyWhatIsThere` (was `PotIsConserved`) makes the next pot of it. The market's fees come in by `Collect`, an instruction of its own.
#   The history sentences no longer assume that the reward's Core is Percolator Core. They assume one more thing: that no claim address is
#   the reward's authority (a SHA-256 collision).
_now = lambda old, news, verdict, why: _again(old, news, verdict, why, "8935543")
_RW, _BP = "Percolator.Reward.Proofs.", "Percolator.BufferPools."
_NEXT = [_RW + "StartEpoch.sellsOnlyWhatIsThere", "def:Percolator.Reward.Audit.StartEpoch.Call.total"]
_now("TypedRewardExitLiveness.reward_epoch_conserved", [_RW + "SettleEpoch.potIsShared", _RW + "ClaimQuote.owesLess", *_NEXT], None,
     "the bidders are owed their part, at most the pot; the rest stays in the vault, owed to nobody, and is part of the next pot")
_now("TypedRewardModuleSpecs.rewardModule_deposit_claim_conserved", [_RW + "SettleEpoch.potIsShared", _RW + "History.sharesCovered",
     _RW + "SubmitBid.onlyIf", *_NEXT], None,
     "the rest of a pot is no number in the record any more: it stays in the vault, owed to nobody, and is part of the next pot")
for _o in ("rewardModule_startEpoch_resolved_submin_clears", "startEpochTail_terminal_dust_succeeds"):
    _now("TypedRewardModuleSpecs." + _o, [_RW + "StartEpoch.works", *_NEXT, "def:Percolator.Reward.Audit.StartEpoch.Call.pot",
         "def:Percolator.Reward.Audit.StartEpoch.Call.virtBids", _RW + "Collect.works"], None,
         "two instructions now: Collect takes what the market has accrued, then a pot below the minimum starts whole and without a reserve bid. Only "
         "Collect needs Core's yes, as the claim did before")
for _o in ("TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer", "TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer"):
    _now(_o, [_BP + "Proofs.RequestPromises.is_queued", "def:" + _BP + "Audit.Withdraw.Due"], None,
         "the receipt holds the slot of the request; Due adds the pool's waiting time, which never changes")
# --- be20f92 (#517, closes #499): 13 rows read again, verdicts kept. A pot goes without a reserve price only if the market is gone, or it is resolved,
# the rewards are collected and, new, every gain is claimed (`StartEpoch.Call.over`). Until then a pot below the minimum waits, and anybody can send the
# difference. New sentence: `StartEpoch.noReserveOnlyWhenOver`. The cited sentences keep their text and only have the new condition below them.
_now = lambda old, news, verdict, why: _again(old, news, verdict, why, "be20f92")
for _o in ("rewardModule_startEpoch_resolved_submin_clears", "startEpochTail_terminal_dust_succeeds"):
    _now("TypedRewardModuleSpecs." + _o, [_RW + "StartEpoch.works", _RW + "StartEpoch.noReserveOnlyWhenOver", *_NEXT,
         "def:Percolator.Reward.Audit.StartEpoch.Call.pot", "def:Percolator.Reward.Audit.StartEpoch.Call.over",
         "def:Percolator.Reward.Audit.StartEpoch.Call.virtBids", _RW + "Collect.works"], None,
         "a pot below the minimum also waits until every gain of the resolved market is claimed")
# --- 06bd6ed (#488): 3 rows read again, verdicts kept. An order of the limit book ends at a Unix time, not at a slot. The cited sentences keep their
# text; `CanAnswer` below them compares the expiry with the clock's time. New sentence: `neverAfterItsTime`.
# The lines of the cited page moved, so one row names its theorems here.
_again("TypedCompanionStrengthened.tryFillOrderSlot_partial_stop_latches_triggered", ["Percolator.LimitBook.Audit.Trade.tradeGoesThrough",
       "Percolator.LimitBook.Proofs.effects", "Percolator.LimitBook.Proofs.neverGrows"], None,
       "a partly filled stop, take-profit or trailing order is marked as triggered and stays so", "06bd6ed")
# --- 7e386b1 (#480): 4 rows read again, verdicts kept. An order that may only reduce, all or nothing, is complete when it closes the whole position that
# is left: that fill ends it (`Completes`). `filled` below the cited sentences has that case, and so has `CanAnswer`. What a linked order loses, who may
# place and cancel, and the mark of a triggered order are as they were.
_now = lambda old, news, verdict, why: _again("TypedCompanionStrengthened." + old, news, verdict, why, "7e386b1")
_LBP, _LBA = "Percolator.LimitBook.Proofs.", "Percolator.LimitBook.Audit."
_now("limitMatcher_place_and_cancel_require_owner_signer", [_LBP + "onlyIf", "def:" + _LBA + "ByOwner", _LBP + "ownerStays"], None,
     "placing and cancelling need the signature of the owner of the book; the owner never changes")
_now("limitMatcher_oco_sync_reduces_sibling", ["def:" + _LBA + "filled"], None,
     "the linked order of the same market loses min(fill, its size), and at 0 it is inactive, also when the fill completes the other order")
_now("tryFillOrderSlot_partial_stop_latches_triggered", [_LBA + "Trade.tradeGoesThrough", _LBP + "effects", _LBP + "neverGrows"], None,
     "a stop, take-profit or trailing order of which something is left after a fill is marked as triggered and stays so")
_now("tryFillOrderSlot_latched_stop_fills_after_retrace", [_LBP + "quoteWorks", _LBP + "marketOrderPrice"], None,
     "a triggered order still trades after the price goes back, not at an old price or in a winddown (#430)")
R = [(r[0], r[1] if r[2] == "PARKED" else [_renamed(n) for n in r[1]], *r[2:]) for r in R]
R = list({r[0]: r for r in R}.values())  # a later add() for the same row overrides an earlier one (re-reviews)
# The theorems that each row named so far. A row that names fewer now is printed: when a sentence moves, a citation by page and line finds
# nothing, and the row would stand without its theorem.
with open(os.path.join(HERE, "replacements.tsv"), encoding="utf-8") as fh:
    NAMED = {c[0]: {_renamed(n.split("@")[0]) for n in c[1].split(",") if n != "-"} for c in (l.split("\t") for l in fh) if len(c) > 2}
with open(os.path.join(HERE, "replacements.tsv"), "w", encoding="utf-8") as fh:
    sha = pl.git("rev-parse", "--short=7", REV).decode().strip()
    fh.write(f"# reviewed replacements for non-SAME ledger rows; fingerprints pinned at {sha} by proof-ledger/make_replacements.py\n")
    fh.write("old_name\tnew_names\tverdict\treviewed_fp\treviewed_at\treason\n")
    for old, news, verdict, reason in R:
        pins = []
        for n in news:
            if verdict == "PARKED":
                pins.append(n)
                continue
            d = ix.dfull[n[4:]] if n.startswith("def:") else resolve(n)
            pins.append(f"{'def:' if n.startswith('def:') else ''}{d['name']}@{pl.fingerprint(ix, d)}")
        gone = NAMED.get(old, set()) - {p.split("@")[0] for p in pins}
        if gone:
            print("NAMES FEWER", old, "without", ", ".join(sorted(gone)))
        cur = ix.full.get(old)
        if cur is None:
            d, how, _ = pl.lookup(ix, old)
            cur = d if how == "MOVED" else None
        rfp = pl.fingerprint(ix, cur) if cur is not None else "-"
        fh.write("\t".join([old, ",".join(pins) or "-", verdict, rfp, sha, reason.replace("\t", " ")]) + "\n")
print(len(R), "rows")
