/- OWN audit for percolator-lean 4750c04 (HEAD; not upstream), REPORT-final.txt section 2. Same method as
   ../a361ab7/AuditAxioms.lean + AuditPrivate.lean, merged and extended:
   (1) `#print axioms` of the theorems named in the closing comments / commits of issues #78 #80 #81 #82 #83 #84 #88
       #89 #90 #91 (plus the earlier T1 / T-loader / flat-NI headliners);
   (2) independent kernel-term walk over every constant whose (user) name is rooted in Percolator or LeanSVM,
       now INCLUDING private constants (their user name is recovered with privateToUserName?);
   (3) @[implemented_by] / @[extern] on Percolator/LeanSVM constants.
   The import list is generated: `Percolator` + every Percolator/Verify/*.lean module of the tree it runs in
   (114 modules at 4750c04). Run: cd <tree>/percolator-lean && lake env lean <this file>. -/
import Percolator
import Percolator.Verify.HygieneCheck
import Percolator.Verify.PureChainInvariants
import Percolator.Verify.PureKernels
import Percolator.Verify.PureLiquidateAndWindDown
import Percolator.Verify.PureTradeCore
import Percolator.Verify.TypedAdlSafety
import Percolator.Verify.TypedAuditIndex
import Percolator.Verify.TypedBufferExitLiveness
import Percolator.Verify.TypedCensorshipBounds
import Percolator.Verify.TypedChainComposition
import Percolator.Verify.TypedChainSums
import Percolator.Verify.TypedCommitAndSplBridge
import Percolator.Verify.TypedCompanionFixes
import Percolator.Verify.TypedCompanionStrengthened
import Percolator.Verify.TypedCompanionSuite
import Percolator.Verify.TypedComposition
import Percolator.Verify.TypedCoreExactRules
import Percolator.Verify.TypedCoreNiRefreshClaim
import Percolator.Verify.TypedCoreNiRefreshClaimSupport
import Percolator.Verify.TypedCoreNiSimpleVault
import Percolator.Verify.TypedCoreNiTrade
import Percolator.Verify.TypedCoreNoninterference
import Percolator.Verify.TypedCoreOwnerScopedNi
import Percolator.Verify.TypedCoreUnconditionalExit
import Percolator.Verify.TypedEwmaAndOcoSpecs
import Percolator.Verify.TypedFrozenAndGenesis
import Percolator.Verify.TypedGeneralLiveness
import Percolator.Verify.TypedGenesisFlatExit
import Percolator.Verify.TypedGenesisReachable
import Percolator.Verify.TypedGovCpiDisjoint
import Percolator.Verify.TypedGovernanceSpecs
import Percolator.Verify.TypedHygieneCheck
import Percolator.Verify.TypedIncentivesGenesisSpecs
import Percolator.Verify.TypedIncentivesNotice
import Percolator.Verify.TypedIncentivesSpecs
import Percolator.Verify.TypedInsCpiForward
import Percolator.Verify.TypedInsCpiNonVacuity
import Percolator.Verify.TypedInsExitLiveness
import Percolator.Verify.TypedInsSlippageAndNoSat
import Percolator.Verify.TypedInsWithdrawExists
import Percolator.Verify.TypedInsWithdrawPayment
import Percolator.Verify.TypedInsuranceSpecs
import Percolator.Verify.TypedKernelInvMkt
import Percolator.Verify.TypedKernelInvPfl
import Percolator.Verify.TypedKernelSpecs
import Percolator.Verify.TypedLiqAdlExports
import Percolator.Verify.TypedLiqChainCommit
import Percolator.Verify.TypedLiqEnv4
import Percolator.Verify.TypedLiqForwardHelpers
import Percolator.Verify.TypedLiqId
import Percolator.Verify.TypedLiqMeta
import Percolator.Verify.TypedLiqMode1
import Percolator.Verify.TypedLiqMode1Chain
import Percolator.Verify.TypedLiqMode1Exists
import Percolator.Verify.TypedLiqMode1Helpers
import Percolator.Verify.TypedLiqMode1StackFrame
import Percolator.Verify.TypedLiqPhases
import Percolator.Verify.TypedLiquidationExists
import Percolator.Verify.TypedMarketCreateRules
import Percolator.Verify.TypedMarketSumsSV
import Percolator.Verify.TypedMarketSumsT1
import Percolator.Verify.TypedMarketSumsT2
import Percolator.Verify.TypedMarketSumsT3
import Percolator.Verify.TypedMarketSumsT4
import Percolator.Verify.TypedMarketSumsTrace
import Percolator.Verify.TypedMarketSumsTransport
import Percolator.Verify.TypedMatcherSpecs
import Percolator.Verify.TypedMigrationBounty
import Percolator.Verify.TypedModuleMathAndIns
import Percolator.Verify.TypedMultiDexIsolation
import Percolator.Verify.TypedMultiDexUnscopedExit
import Percolator.Verify.TypedMultiMarketOutageExit
import Percolator.Verify.TypedOracleAdapterSpecs
import Percolator.Verify.TypedOracleAmmSpecs
import Percolator.Verify.TypedOutageExit
import Percolator.Verify.TypedPnlSolvent
import Percolator.Verify.TypedPortfolioSumsSV
import Percolator.Verify.TypedPortfolioSumsT1
import Percolator.Verify.TypedPortfolioSumsT2
import Percolator.Verify.TypedPortfolioSumsT3
import Percolator.Verify.TypedPortfolioSumsTrace
import Percolator.Verify.TypedProofBAndD
import Percolator.Verify.TypedReduceOnlyAdmission
import Percolator.Verify.TypedReduceOnlyForward
import Percolator.Verify.TypedReduceOnlyForwardPrefix
import Percolator.Verify.TypedReduceOnlyForwardStep
import Percolator.Verify.TypedRewardClaimExists
import Percolator.Verify.TypedRewardClaimTail
import Percolator.Verify.TypedRewardExitLiveness
import Percolator.Verify.TypedRewardModuleSpecs
import Percolator.Verify.TypedSequentialShortfall
import Percolator.Verify.TypedSimpleSpecs
import Percolator.Verify.TypedSimpleWire
import Percolator.Verify.TypedTradeAndLiqSpecs
import Percolator.Verify.TypedTradeWire1
import Percolator.Verify.TypedTradeWire2
import Percolator.Verify.TypedTradeWire3
import Percolator.Verify.TypedUnwindStutter
import Percolator.Verify.TypedVaultAmmExit
import Percolator.Verify.TypedVaultAmmRewards
import Percolator.Verify.TypedVaultAuditSpecs
import Percolator.Verify.TypedVaultExitLiveness
import Percolator.Verify.TypedVaultSpecs
import Percolator.Verify.TypedVaultWire
import Percolator.Verify.TypedVaultWithdrawCpi
import Percolator.Verify.TypedVaultWithdrawExists
import Percolator.Verify.TypedVaultWithdrawFinal
import Percolator.Verify.TypedVetoComposition
import Percolator.Verify.TypedWindDownAndLiveness
import Percolator.Verify.TypedWindDownComplete
import Percolator.Verify.TypedWindDownMulti
import Percolator.Verify.TypedWindDownTrace
import Percolator.Verify.TypedWithdrawQueueNi
import Percolator.Verify.TypedWithdrawQueueNiAgave

open Lean Elab Command

#print axioms Percolator.Verify.TypedMarketSumsTrace.programAgaveTrace_bucketSums_from_genesis
#print axioms Percolator.Verify.TypedMarketSumsTrace.programAgaveTrace_marketSums_from_genesis
#print axioms Percolator.Verify.TypedPortfolioSumsTrace.programAgaveTrace_portfolioSums_from_genesis
#print axioms Percolator.Verify.TypedMultiDexUnscopedExit.multiDex_agaveTrace_from_genesis_inv_and_sums
#print axioms Percolator.Verify.TypedMultiDexUnscopedExit.multiDex_core_flat_withdraw_from_genesis
#print axioms Percolator.Verify.TypedMultiDexUnscopedExit.concreteMultiDexWorld_satisfies_domain
#print axioms Percolator.Verify.TypedCoreOwnerScopedNi.core_unconditional_flat_withdraw_with_owner_other_txs
#print axioms Percolator.Verify.TypedGenesisFlatExit.core_unconditional_flat_withdraw_from_genesis
#print axioms Percolator.Verify.TypedVaultWithdrawFinal.handleWithdrawVault_flat_exists
#print axioms Percolator.Verify.TypedInsWithdrawExists.handleWithdrawK_exists
#print axioms Percolator.Verify.TypedInsWithdrawPayment.handleWithdrawK_payment_exists
#print axioms Percolator.Verify.TypedInsWithdrawPayment.handleWithdrawBuffer_payment_exists
#print axioms Percolator.Verify.TypedRewardClaimTail.handleClaimQuote_exists
#print axioms Percolator.Verify.TypedRewardClaimTail.reward_claim_quote_liveness_and_solvency
#print axioms Percolator.Verify.TypedWithdrawQueueNi.protected_payout_never_shrinks
#print axioms Percolator.Verify.TypedWithdrawQueueNiAgave.protected_matured_receipt_ni
#print axioms Percolator.Verify.TypedWithdrawQueueNiAgave.pvWithdraw_requires_owner_signer
#print axioms Percolator.Verify.TypedWindDownMulti.probeBankrupt_sequence_marks_all_bankrupt_legs
#print axioms Percolator.Verify.TypedWindDownMulti.winddown_zero_oi_exit_all_claimants
#print axioms Percolator.Verify.TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonzero_oi
#print axioms Percolator.Verify.TypedLiqMode1Chain.undercollateralized_portfolio_admits_liquidation
#print axioms Percolator.Verify.TypedReduceOnlyForward.trader_reducing_close_forward_core_and_matcher
#print axioms Percolator.Verify.TypedReduceOnlyForward.oracleAmmQuoteBody_reducing_exists
#print axioms Percolator.Verify.TypedVaultAmmExit.vault_amm_exit_enables_lp_withdraw
#print axioms Percolator.Verify.TypedVaultAmmExit.vault_totalPendingShares_conserved
#print axioms Percolator.Verify.TypedVaultAmmExit.dust_request_cannot_trigger_amm_exit
#print axioms Percolator.Verify.TypedCoreUnconditionalExit.core_unconditional_flat_withdraw_after_other_users
#print axioms Percolator.Verify.TypedMigrationBounty.bounty_core_frozen_and_withdraw_to_migrate
#print axioms Percolator.Verify.TypedMigrationBounty.bounty_loader_linked_frozen_upgrade_auth

namespace BVAudit
partial def walk (env : Environment) (c : Name) : StateM (Std.HashMap Name (Array Name)) (Array Name) := do
  if let some r := (← get).get? c then return r
  modify (·.insert c #[])
  let deps (e : Expr) : StateM (Std.HashMap Name (Array Name)) (Array Name) := do
    let mut acc : Array Name := #[]
    for d in e.getUsedConstants do
      for a in (← walk env d) do
        unless acc.contains a do acc := acc.push a
    return acc
  let merge (xs ys : Array Name) : Array Name := ys.foldl (fun a y => if a.contains y then a else a.push y) xs
  -- NOTE (fixed here): the a361ab7/ccce611 copies of this walker used `return` inside these match arms, which in
  -- do-notation exits the whole function, so the memo entry stayed #[] and a SECOND visit of a constant saw no
  -- axioms. The environment-wide union was still complete (every axiom's first visit propagates up to the rooted
  -- constant being walked), but per-constant attribution and the "constants using" count were not. Each arm below
  -- is a pure value, and the memo is written before returning.
  let r : Array Name ← (match env.find? c with
    | some (.axiomInfo v) => do pure (merge #[c] (← deps v.type))
    | some (.defnInfo v) => do pure (merge (← deps v.type) (← deps v.value))
    | some (.thmInfo v) => do pure (merge (← deps v.type) (← deps v.value))
    | some (.opaqueInfo v) => do pure (merge (← deps v.type) (← deps v.value))
    | some (.inductInfo v) => do
        let mut a ← deps v.type
        for ct in v.ctors do a := merge a (← walk env ct)
        pure a
    | some (.ctorInfo v) => deps v.type
    | some (.recInfo v) => deps v.type
    | _ => pure #[])
  modify (·.insert c r)
  pure r
def userRoot (n : Name) : Name := match privateToUserName? n with | some u => u.getRoot | none => n.getRoot
end BVAudit

#eval show CommandElabM Unit from do
  let env := (← getEnv).setExporting false
  let names := env.constants.toList.filterMap fun (nm, _) =>
    let root := BVAudit.userRoot nm
    if root == `Percolator || root == `LeanSVM then some nm else none
  let isThm := fun n => match env.find? n with | some (.thmInfo _) => true | _ => false
  let nThm := names.filter isThm |>.length
  let nPriv := names.filter isPrivateName |>.length
  let nComp := names.filter (fun n => (`LeanSVM.Compiler).isPrefixOf n) |>.length
  let (results, _) := (names.mapM (fun n => do return (n, ← BVAudit.walk env n))).run {}
  let std : Array Name := #[``propext, ``Classical.choice, ``Quot.sound]
  let mut union : Array Name := #[]
  for (_, axs) in results do
    for a in axs do
      unless union.contains a do union := union.push a
  let bad := results.filter fun (_, axs) => axs.any (fun a => !std.contains a)
  logInfo m!"independent walk: {names.length} constants rooted (by user name) in Percolator/LeanSVM, {nThm} theorems, {nPriv} private, {nComp} LeanSVM.Compiler.*; union of reachable axioms = {union}; constants using a NON-standard axiom: {bad.length}{if bad.isEmpty then m!"" else m!" e.g. {(bad.take 20).map (·.1)}"}"

#eval show CommandElabM Unit from do
  let env ← getEnv
  let rooted := env.constants.toList.filterMap fun (nm, _) =>
    let root := BVAudit.userRoot nm
    if root == `Percolator || root == `LeanSVM then some nm else none
  let impl := rooted.filter fun n => (Lean.Compiler.implementedByAttr.getParam? env n).isSome
  let nonCtor := impl.filter fun n => n.getString! != "ctorIdx"
  let ext := rooted.filter fun n => Lean.isExtern env n
  logInfo m!"implemented_by on Percolator/LeanSVM constants: {impl.length} (non-ctorIdx: {nonCtor}); extern: {ext.length} {ext.take 20}"
