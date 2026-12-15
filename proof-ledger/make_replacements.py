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
A_ISSUE = "draft issue A (REVIEW): per-transaction bankruptcy charge provenance"
B_ISSUE = "draft issue B (REVIEW): Op12 mode-1 takeover zero-charge"
add(TBSA + "CounterLiquidation.compiled_liquidation_charge_effect", ["AbstractCoreLiqBridge.liq_commit_effect"], "WEAKER",
    "handler->commitTx charge survives only as `∃ sf, buffer' = buffer - minU sf buffer ∧ cum' = cum + minU sf buffer`; "
    "sf no longer = SettlementExact (genuineShortfall of the victim leg via TransactionSettlementOrigin) and the `mode = 1 -> sf = 0` conjunct is gone. " + A_ISSUE)
add(TBSA + "compiled_clearDeadLeg_charge_effect", ["AbstractCoreOp13.clearDeadLeg_commit_effect"], "WEAKER",
    "same as liquidation: Op13 commit effect has `∃ sf` unconstrained; TransactionSettlementOrigin/SettlementExact link lost. " + A_ISSUE)
add(TBSA + "clearDeadLeg_charge_effect", ["AbstractCoreOp13.clearDeadLeg_commit_effect"], "LOST",
    "pre-commit form of the above (DMPCtx market read + TransactionSettlementOrigin); no handler-level origin theorem at head. " + A_ISSUE)
add(TBSA + "transaction_settlement_origin", [], "LOST",
    "TransactionSettlementOrigin/SettlementExact are referenced by no theorem outside AbstractBufferShortfallKernels at head; "
    "the kernel fact compiled_settle_charge_effect survives but is never lifted to a serialized transaction. " + A_ISSUE)
add(TBSA + "CompiledBufferStep.extract", ["AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation"], "LOST",
    "per-step event extraction from the actual compiled run (StepOriginSpec) has no counterpart; new trace events are existential. " + A_ISSUE)
add(TBSA + "CompiledBufferStep.event_spec", ["AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation"], "LOST",
    "as extract. " + A_ISSUE)
add(TBSA + "CompiledBufferTrace.provenance", ["AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation"], "LOST",
    "no `∀ e ∈ events, e = step.event ∧ StepExtractedEvent step e`; in the new theorem `events` is ∃-chosen and each "
    "e.shortfall is the free sf of the abstract step, so sumGenuineShortfalls/sumUncovered are unconstrained. " + A_ISSUE)
add(TBSA + "buffer_shortfall_trace_conservation", ["AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation"], "WEAKER",
    "MIXED: coverage up (any of 21 Core opcodes, not 6 step kinds) but the provenance conjunct is dropped and events/shortfalls are existential, "
    "so the waterfall identity only constrains cumBadDebtPaid. " + A_ISSUE)
add(TBSA + "CompiledBufferTrace.counterTrace", ["AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation"], "SUBSUMED-HELPER",
    "modular cumBadDebtPaid correspondence is a conjunct of the new trace theorem")
add(TBSA + "counterTrace_modular", ["AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation"], "SUBSUMED-HELPER",
    "arithmetic over CounterTrace; folded into the new trace theorem's induction")
add(TBSA + "counter_certificate_trace_conservation", ["AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation"], "SUBSUMED-HELPER",
    "certificate-only (assumed per-step counters) version; strictly subsumed")
add(TBSA + "compiled_settle_counter_certificate", [K + "compiled_settle_charge_effect"], "SUBSUMED-HELPER",
    "kernel settle certificate; compiled_settle_charge_effect (ChargeEffect ∧ SettlementExact) is unchanged")
add(TBSA + "compiled_takeover_counter_frame", [], "LOST",
    "Op12 with liquidationInputMode = 1 keeps buffer and cumBadDebtPaid at commitTx: no compiled statement at head "
    "(TypedLiqId.mode1_badDebt is a memory-level phase lemma; liq_commit_effect allows any sf). " + B_ISSUE)
add(TBSA + "nonbankrupt_ops_never_charge_buffer",
    ["AbstractBufferShortfall.compiled_core21_nonbankrupt_ops_never_charge_buffer", "AbstractCoreOp10Op11.refresh_commit_effect",
     "AbstractCoreOp10Op11.trade_commit_effect", "AbstractCoreOp23.matcher_commit_effect"], "WEAKER",
    "refresh/trade/op23 branches: EQUIVALENT via *_commit_effect (buffer and cumBadDebtPaid fixed). liquidate-mode-1 branch: LOST. "
    "The generic compiled_core21_nonbankrupt_ops_never_charge_buffer needs `hNB : ∀ w', AbsRel c' w' -> ¬ IsBankruptcyStep w w'`, which no theorem "
    "discharges and which is false for a takeover liquidation; it also drops the buffer conjunct. " + B_ISSUE)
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
add(TBSA + "compiled_depositBuffer_counter_frame", ["AbstractCorePoolOps.compiled_op24_refines_abstract"], "EQUIVALENT",
    "derivable: every AbstractPoolOp step leaves cumBadDebtPaid fixed (abstractCore21Step_badDebt pool case is `rfl`); not restated as a theorem")
add(TBSA + "compiled_withdrawBuffer_counter_frame", ["AbstractCorePoolOps.compiled_op25_refines_abstract"], "EQUIVALENT", "as op24")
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
    raise SystemExit(f"cannot resolve replacement {n} at {REV}: {[d['name'] for d in c]}")


with open(os.path.join(HERE, "replacements.tsv"), "w", encoding="utf-8") as fh:
    sha = pl.git("rev-parse", "--short=7", REV).decode().strip()
    fh.write(f"# reviewed replacements for non-SAME ledger rows; fingerprints pinned at {sha} by proof-ledger/make_replacements.py\n")
    fh.write("old_name\tnew_names\tverdict\treviewed_fp\treviewed_at\treason\n")
    for old, news, verdict, reason in R:
        pins = []
        for n in news:
            d = resolve(n)
            pins.append(f"{d['name']}@{pl.fingerprint(ix, d)}")
        cur = ix.full.get(old)
        if cur is None:
            d, how, _ = pl.lookup(ix, old)
            cur = d if how == "MOVED" else None
        rfp = pl.fingerprint(ix, cur) if cur is not None else "-"
        fh.write("\t".join([old, ",".join(pins) or "-", verdict, rfp, sha, reason.replace("\t", " ")]) + "\n")
print(len(R), "rows")
