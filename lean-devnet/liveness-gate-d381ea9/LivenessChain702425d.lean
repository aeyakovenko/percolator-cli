/-
  LIVENESS gate audit, percolator-lean 702425d (LivenessChainE0d3c32 + the #114/#115 open-delayed vault discharge, #113 spot sufficiency) (lean-svm b8f100f). OUR file, not upstream.
  Run from the upstream tree:  lake env lean <this file>
  (1) #check + #print axioms for every theorem cited in the liveness chain of REPORT.txt;
  (2) small lifts of handler-level theorems to the full program ENTRYPOINT (dispatcher) using upstream's
      TypedEntrypointDispatch.entry_opcode_iff / entry_ok_iff (the #105 dispatcher-lifting lemma);
  (3) one composition lemma: pool RequestWithdraw post-state discharges the `delayed` premise of the
      CPI-discharged pool Withdraw (#101) once the delay has matured.
-/
import Percolator.Verify.TypedEntrypointDispatch
import Percolator.Verify.TypedCoreCpiDischarge
import Percolator.Verify.TypedVaultCpiDischarge
import Percolator.Verify.TypedInsRequestCloseExists
import Percolator.Verify.TypedCloseAccountExists
import Percolator.Verify.TypedWithdrawOpenMultiLeg
import Percolator.Verify.TypedReduceOnlyOffMark
import Percolator.Verify.TypedWindDownLosingComplete
import Percolator.Verify.TypedVaultWithdrawFull
import Percolator.Verify.TypedVaultAmmExit
import Percolator.Verify.TypedVaultOpenDelayedDischarge
import Percolator.Verify.TypedVaultOpenDelayedFinal
import Percolator.Verify.TypedVaultSpotAlignedSufficiency
import Percolator.Verify.TypedVaultWithdrawSpotSafety
import Percolator.Verify.TypedVaultOpenDelayedWitness

set_option autoImplicit false

namespace LivenessGate
open LeanSVM LeanSVM.Verify Percolator
open Percolator.Verify.TypedEntrypointDispatch

/-! ## (2) dispatcher lifts of handler-level exit theorems -/

/-- Pool Withdraw (kind 0 / 1), CPI DISCHARGED (#101, no CalleeOk/PayContract premise), lifted to the
    insurance_module ENTRYPOINT. Upstream lifts only the older form that still assumes `PayExtra`. -/
theorem ins_withdraw_entry_end_to_end {kind : UInt8} {s : SvmState} {input : Ptr} {n : UInt64}
    {pool receipt owner dex mkt destTok mint vault tokProg percProg : AccountView}
    {progId : Ptr} {ix : LeanSVM.ByteSlice} {ins : UInt64}
    (H : Percolator.Verify.TypedCoreCpiDischarge.EndToEndPoolHyps kind s input n pool receipt owner dex mkt
      destTok mint vault tokProg percProg progId ix ins)
    (kindByte : s.readU8 (pool.dataPtr + InsuranceModule.InsPoolOff.poolKind) = kind)
    (opcode : OpcodeInput 2 input s) :
    ∃ t, InsuranceModule.entrypoint input s = (0, t) ∧
      t.readU64 (pool.dataPtr + InsuranceModule.InsPoolOff.totalShares) =
        s.readU64 (pool.dataPtr + InsuranceModule.InsPoolOff.totalShares) - s.readU64 (ix.ptr + 1) ∧
      t.readU64 (receipt.dataPtr + InsuranceModule.InsRecOff.shares) =
        s.readU64 (receipt.dataPtr + InsuranceModule.InsRecOff.shares) - s.readU64 (ix.ptr + 1) := by
  obtain ⟨t, run, h1, h2, _⟩ := Percolator.Verify.TypedCoreCpiDischarge.handleWithdraw_end_to_end H kindByte
  exact ⟨t, (entry_opcode_iff .insurance_module opcode (by rfl)).mpr run, h1, h2⟩

/-- Pool RequestWithdraw (#109) at the insurance_module ENTRYPOINT. -/
theorem ins_request_entry {s : SvmState} {kind : UInt8} {input : Ptr}
    {pool receipt owner mkt : AccountView} {ix : LeanSVM.ByteSlice} {progId : Ptr} {n : UInt64}
    (H : Percolator.Verify.TypedInsRequestCloseExists.ReqHyps s kind input pool receipt owner mkt ix progId)
    (hpeek : InsuranceModule.peekPoolKind input s = .ok kind s)
    (hIx : Input.parseIxOnly input s = .ok (n, pool, ix, progId) s)
    (hLen : decide (ix.len ≥ 1) = true) (hop : s.readU8 (ix.ptr + 0) = 4) :
    ∃ s1, InsuranceModule.entrypoint input s = (0, s1) ∧
      Percolator.Verify.TypedInsRequestCloseExists.ReqPost s s1 kind pool receipt mkt ix := by
  obtain ⟨s1, run, post⟩ :=
    Percolator.Verify.TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists H hpeek hIx hLen hop
  exact ⟨s1, (entry_ok_iff .insurance_module).mpr run, post⟩

/-- Pool CloseReceipt (#109) at the insurance_module ENTRYPOINT. -/
theorem ins_close_entry {s : SvmState} {input : Ptr}
    {receipt owner : AccountView} {ix : LeanSVM.ByteSlice} {progId : Ptr} {n : UInt64}
    (H : Percolator.Verify.TypedInsRequestCloseExists.CloseHyps s input receipt owner ix progId)
    (hIx : Input.parseIxOnly input s = .ok (n, receipt, ix, progId) s)
    (hLen : decide (ix.len ≥ 1) = true) (hop : s.readU8 (ix.ptr + 0) = 3) :
    ∃ s1, InsuranceModule.entrypoint input s = (0, s1) ∧
      Percolator.Verify.TypedInsRequestCloseExists.ClosePost s s1 receipt owner := by
  obtain ⟨s1, run, post⟩ :=
    Percolator.Verify.TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists H hIx hLen hop
  exact ⟨s1, (entry_ok_iff .insurance_module).mpr run, post⟩

/-- CloseAccount (op 19, #111) at the percolator ENTRYPOINT. -/
theorem core_close_account_entry (input progId : Ptr) (acc authority dest : AccountView)
    (ix : LeanSVM.ByteSlice) (n : UInt64) (s : SvmState)
    (hdr : Percolator.Verify.TypedCloseAccountExists.CloseHdr s input acc authority dest progId ix)
    (lay : Percolator.Verify.TypedCloseAccountExists.CloseLay acc dest)
    (hparseIx : Input.parseIxOnly input s = .ok (n, acc, ix, progId) s)
    (hlen : 1 ≤ ix.len.toNat) (hop : s.readU8 ix.ptr = 19) :
    ∃ u, Core.entrypoint input s = (0, u) ∧
      Percolator.Verify.TypedCloseAccountExists.ClosePost s u acc dest := by
  obtain ⟨u, run, post⟩ := Percolator.Verify.TypedCloseAccountExists.op19_closeAccount_dispatch_exists
    input progId acc authority dest ix n s hdr lay hparseIx hlen hop
  exact ⟨u, (entry_ok_iff .percolator).mpr run, post⟩

/- (the lift of TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end was removed: that module does not
   build at b0a15c8 / aa59972) -/

/-! ## (3) composition: pool RequestWithdraw -> matured Withdraw (`delayed` premise of EndToEndPoolHyps) -/

theorem pool_request_discharges_withdraw_delay {s s1 s' : SvmState} {kind : UInt8}
    {pool receipt mkt : AccountView} {ix ixW : LeanSVM.ByteSlice}
    (post : Percolator.Verify.TypedInsRequestCloseExists.ReqPost s s1 kind pool receipt mkt ix)
    (reqPos : s.readU64 (ix.ptr + 1) > 0)
    (syncPend : s'.readU64 (receipt.dataPtr + InsuranceModule.InsRecOff.pendingWithdrawShares) =
      s1.readU64 (receipt.dataPtr + InsuranceModule.InsRecOff.pendingWithdrawShares))
    (syncUnlock : s'.readU64 (receipt.dataPtr + InsuranceModule.InsRecOff.withdrawUnlockSlot) =
      s1.readU64 (receipt.dataPtr + InsuranceModule.InsRecOff.withdrawUnlockSlot))
    (matured : s.slot + s.readU64 (pool.dataPtr + InsuranceModule.InsPoolOff.withdrawDelaySlots) ≤ s'.slot)
    (burnLe : s'.readU64 (ixW.ptr + 1) ≤ s.readU64 (ix.ptr + 1)) :
    0 < s'.readU64 (receipt.dataPtr + InsuranceModule.InsRecOff.pendingWithdrawShares) ∧
    s'.readU64 (ixW.ptr + 1) ≤ s'.readU64 (receipt.dataPtr + InsuranceModule.InsRecOff.pendingWithdrawShares) ∧
    s'.readU64 (receipt.dataPtr + InsuranceModule.InsRecOff.withdrawUnlockSlot) ≤ s'.slot := by
  obtain ⟨_, hPend, _, hUnlock, _⟩ := post
  rw [syncPend, hPend, syncUnlock, hUnlock]
  exact ⟨reqPos, burnLe, matured⟩

end LivenessGate

/-! ## (1) every cited theorem: statement present + axioms -/
open Percolator.Verify in
section
-- fund type 1 (cross / canary)
#check @TypedReduceOnlyOffMark.oracleAmm_and_tradeCore_reducing_offMark_exists
#check @TypedReduceOnlyOffMark.oracleAmm_and_tradeNettedCore_reducing_offMark_exists
#check @TypedReduceOnlyOffMark.tradeCore_mode1_offMark_exists
#check @TypedReduceOnlyOffMark.tradeNettedCore_reducing_offMark_exists
#check @TypedMultiMarketOutageExit.op10_refreshLeg_constructive
#check @TypedWithdrawOpenMultiLeg.op7_withdraw_open_multiLeg_live_constructive
#check @TypedWithdrawOpenMultiLeg.op7_withdraw_two_leg_live_witness
#check @TypedEntrypointDispatch.core_entrypoint_exit_exists
#check @TypedCloseAccountExists.op19_closeAccount_dispatch_exists
#check @TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists
#check @TypedCloseAccountExists.closeAccount_concrete_witness
-- fund type 2 (vault LP)
#check @TypedEntrypointDispatch.vault_request_delayed_exists
#check @TypedEntrypointDispatch.vault_withdraw_delayed_exists
#check @TypedVaultWithdrawFull.handleRequestWithdrawVault_delayed_exists
#check @TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists
#check @TypedVaultWithdrawFull.handleWithdrawVault_open_lp_exists
#check @TypedVaultWithdrawFull.vault_delayed_request_and_withdraw_pos_cross_tx
#print TypedVaultWithdrawFull.WithdrawSafety
#check @TypedVaultWithdrawFull.withdrawSafety_open_one_market_witness
#check @TypedVaultAmmExit.vault_amm_exit_request_spec
#check @TypedVaultAmmExit.vault_amm_exit_enables_lp_withdraw
-- fund type 3 (insurance / buffer receipts)
#check @TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists
#check @TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists
#check @TypedInsRequestCloseExists.ins_requestWithdraw_live_witness
#check @TypedCoreCpiDischarge.handleWithdraw_end_to_end
#check @TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end
#check @TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end
#check @TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists
#check @TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists
-- fund type 4 (wind-down)
#check @TypedWindDownAndLiveness.op14_startWindDown_constructive
#check @TypedWindDownLosingLeg.op10_probeBankrupt_winddown_constructive
#check @TypedWindDownLosingLeg.op10_refreshLeg_winddown_zero_shortfall_constructive
#check @TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive
#check @TypedWindDownLosingLeg.probe_and_clear_losing_step
#check @TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonzero_oi
#check @TypedWindDownLosingComplete.drain_mixed_oi_zero
#check @TypedWindDownLosingComplete.winddown_mixed_drain_resolve_claim
#check @TypedWindDownLosingComplete.winddown_three_leg_mixed_sibling_witness
#check @TypedWindDownComplete.winddown_zero_oi_exit_claim_prefix
#check @TypedWindDownComplete.claim_step
end

#print axioms LivenessGate.ins_withdraw_entry_end_to_end
#print axioms LivenessGate.ins_request_entry
#print axioms LivenessGate.ins_close_entry
#print axioms LivenessGate.core_close_account_entry
#print axioms LivenessGate.pool_request_discharges_withdraw_delay
#print axioms Percolator.Verify.TypedReduceOnlyOffMark.oracleAmm_and_tradeCore_reducing_offMark_exists
#print axioms Percolator.Verify.TypedReduceOnlyOffMark.oracleAmm_and_tradeNettedCore_reducing_offMark_exists
#print axioms Percolator.Verify.TypedMultiMarketOutageExit.op10_refreshLeg_constructive
#print axioms Percolator.Verify.TypedWithdrawOpenMultiLeg.op7_withdraw_open_multiLeg_live_constructive
#print axioms Percolator.Verify.TypedWithdrawOpenMultiLeg.op7_withdraw_two_leg_live_witness
#print axioms Percolator.Verify.TypedEntrypointDispatch.core_entrypoint_exit_exists
#print axioms Percolator.Verify.TypedCloseAccountExists.op19_closeAccount_dispatch_exists
#print axioms Percolator.Verify.TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists
#print axioms Percolator.Verify.TypedCloseAccountExists.closeAccount_concrete_witness
#print axioms Percolator.Verify.TypedEntrypointDispatch.vault_request_delayed_exists
#print axioms Percolator.Verify.TypedEntrypointDispatch.vault_withdraw_delayed_exists
#print axioms Percolator.Verify.TypedVaultWithdrawFull.handleWithdrawVault_open_lp_exists
#print axioms Percolator.Verify.TypedVaultWithdrawFull.vault_delayed_request_and_withdraw_pos_cross_tx
#print axioms Percolator.Verify.TypedVaultWithdrawFull.withdrawSafety_open_one_market_witness
#print axioms Percolator.Verify.TypedVaultAmmExit.vault_amm_exit_enables_lp_withdraw
#print axioms Percolator.Verify.TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists
#print axioms Percolator.Verify.TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists
#print axioms Percolator.Verify.TypedInsRequestCloseExists.ins_requestWithdraw_live_witness
#print axioms Percolator.Verify.TypedCoreCpiDischarge.handleWithdraw_end_to_end
#print axioms Percolator.Verify.TypedWindDownAndLiveness.op14_startWindDown_constructive
#print axioms Percolator.Verify.TypedWindDownLosingLeg.op10_probeBankrupt_winddown_constructive
#print axioms Percolator.Verify.TypedWindDownLosingLeg.op10_refreshLeg_winddown_zero_shortfall_constructive
#print axioms Percolator.Verify.TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive
#print axioms Percolator.Verify.TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonzero_oi
#print axioms Percolator.Verify.TypedWindDownLosingComplete.winddown_mixed_drain_resolve_claim
#print axioms Percolator.Verify.TypedWindDownLosingComplete.winddown_three_leg_mixed_sibling_witness
#print axioms Percolator.Verify.TypedWindDownComplete.winddown_zero_oi_exit_claim_prefix
#print axioms Percolator.Verify.TypedWindDownComplete.claim_step

/-! ## e0d3c32: the #101 vault CPI discharge, statements printed so the reader can see the flat / delay-0 scope -/
#check @Percolator.Verify.TypedVaultCpiDischarge.handleWithdrawVault_end_to_end
#check @Percolator.Verify.TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end
#print Percolator.Verify.TypedVaultCpiDischarge.EndToEndVaultHyps
#print Percolator.Verify.TypedVaultWithdrawExists.FreshHyp
#print Percolator.Verify.TypedVaultWithdrawExists.B1Hyp
#print axioms Percolator.Verify.TypedVaultCpiDischarge.handleWithdrawVault_end_to_end
#print axioms Percolator.Verify.TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end
#print axioms Percolator.Verify.TypedVaultCpiDischarge.vault_withdraw_end_to_end_witness

/-! ## 702425d: #114/#115 open delayed vault withdraw, #113 spot-alignment sufficiency -/
#print Percolator.Verify.TypedVaultOpenDelayedDischarge.CoreOp7TrailReadFacts
#print Percolator.Verify.TypedVaultOpenDelayedDischarge.StableCoreOp7TrailReadFacts
#print Percolator.Verify.TypedVaultOpenDelayedDischarge.OpenOp7CalleeFacts
#print Percolator.Verify.TypedVaultSpotAlignedSufficiency.PairAccepted
#print Percolator.Verify.TypedVaultSpotAlignedSufficiency.ActiveAligned
#check @Percolator.Verify.TypedVaultOpenDelayedDischarge.payContractTrail5x_of_core_op7
#check @Percolator.Verify.TypedVaultOpenDelayedDischarge.payContractTrail_of_core_op7
#check @Percolator.Verify.TypedVaultOpenDelayedDischarge.handleWithdrawVault_delayed_of_core_op7
#check @Percolator.Verify.TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7
#check @Percolator.Verify.TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7
#check @Percolator.Verify.TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7
#check @Percolator.Verify.TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7
#check @Percolator.Verify.TypedVaultOpenDelayedDischarge.linked_core_op7_trail_exists
#check @Percolator.Verify.TypedVaultOpenDelayedFinal.open_delayed_fixture_core_facts
#check @Percolator.Verify.TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness
#check @Percolator.Verify.TypedVaultOpenDelayedWitness.requested_delayed_open_op7_incompatible
#check @Percolator.Verify.TypedVaultSpotAlignedSufficiency.pvCheckDepositSpotAligned_exists
#check @Percolator.Verify.TypedVaultSpotAlignedSufficiency.pvCheckDepositSpotAligned_exists_of_flat
#check @Percolator.Verify.TypedVaultSpotAlignedSufficiency.withdrawSafety_of_spot_aligned
#check @Percolator.Verify.TypedVaultWithdrawSpotSafety.flat_withdraw_safety
#check @Percolator.Verify.TypedVaultWithdrawSpotSafety.handleWithdrawVault_winddown_without_live_feed_exists
#check @Percolator.Verify.TypedVaultWithdrawSpotSafety.resolved_zero_feed_withdrawal_witness
#check @Percolator.Verify.TypedVaultWithdrawSpotSafety.vault_stalled_oracle_winddown_exit_exists
#check @Percolator.Verify.TypedVaultWithdrawSpotSafety.mid_ramp_withdrawal_rejection_witness
#check @Percolator.Verify.TypedVaultWithdrawSpotSafety.dispatch_diverged_active_leg_rejects
#print axioms Percolator.Verify.TypedVaultOpenDelayedDischarge.payContractTrail5x_of_core_op7
#print axioms Percolator.Verify.TypedVaultOpenDelayedDischarge.payContractTrail_of_core_op7
#print axioms Percolator.Verify.TypedVaultOpenDelayedDischarge.handleWithdrawVault_delayed_of_core_op7
#print axioms Percolator.Verify.TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7
#print axioms Percolator.Verify.TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7
#print axioms Percolator.Verify.TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7
#print axioms Percolator.Verify.TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7
#print axioms Percolator.Verify.TypedVaultOpenDelayedDischarge.linked_core_op7_trail_exists
#print axioms Percolator.Verify.TypedVaultOpenDelayedFinal.open_delayed_fixture_core_facts
#print axioms Percolator.Verify.TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness
#print axioms Percolator.Verify.TypedVaultOpenDelayedWitness.requested_delayed_open_op7_incompatible
#print axioms Percolator.Verify.TypedVaultSpotAlignedSufficiency.pvCheckDepositSpotAligned_exists
#print axioms Percolator.Verify.TypedVaultSpotAlignedSufficiency.pvCheckDepositSpotAligned_exists_of_flat
#print axioms Percolator.Verify.TypedVaultSpotAlignedSufficiency.withdrawSafety_of_spot_aligned
#print axioms Percolator.Verify.TypedVaultWithdrawSpotSafety.flat_withdraw_safety
#print axioms Percolator.Verify.TypedVaultWithdrawSpotSafety.handleWithdrawVault_winddown_without_live_feed_exists
#print axioms Percolator.Verify.TypedVaultWithdrawSpotSafety.resolved_zero_feed_withdrawal_witness
#print axioms Percolator.Verify.TypedVaultWithdrawSpotSafety.vault_stalled_oracle_winddown_exit_exists
#print axioms Percolator.Verify.TypedVaultWithdrawSpotSafety.mid_ramp_withdrawal_rejection_witness
#print axioms Percolator.Verify.TypedVaultWithdrawSpotSafety.dispatch_diverged_active_leg_rejects
