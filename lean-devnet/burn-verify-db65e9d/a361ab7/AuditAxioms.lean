/- OWN audit for percolator-lean a361ab7 (not upstream). Same method as ../ccce611/AuditAxioms.lean, but the import
   set is the WHOLE Verify tree (every Percolator/Verify/*.lean, plus the root `Percolator`), so the new
   TypedCore{Noninterference,NiSimpleVault,NiRefreshClaim(Support),NiTrade,UnconditionalExit}, TypedVaultExitLiveness
   and TypedInsExitLiveness are all in scope. (1) `#print axioms` of the new headline theorems. (2) independent
   kernel-term walk over every constant rooted in Percolator/LeanSVM. (3) list Percolator/LeanSVM constants carrying
   @[implemented_by] or @[extern] (compiler-only overrides: irrelevant to the kernel, relevant to anything executed). -/
import Percolator
import Percolator.Verify.HygieneCheck
import Percolator.Verify.PureChainInvariants
import Percolator.Verify.PureKernels
import Percolator.Verify.PureLiquidateAndWindDown
import Percolator.Verify.PureTradeCore
import Percolator.Verify.TypedAdlSafety
import Percolator.Verify.TypedAuditIndex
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
import Percolator.Verify.TypedCoreUnconditionalExit
import Percolator.Verify.TypedEwmaAndOcoSpecs
import Percolator.Verify.TypedFrozenAndGenesis
import Percolator.Verify.TypedGeneralLiveness
import Percolator.Verify.TypedGenesisReachable
import Percolator.Verify.TypedGovernanceSpecs
import Percolator.Verify.TypedHygieneCheck
import Percolator.Verify.TypedIncentivesGenesisSpecs
import Percolator.Verify.TypedIncentivesSpecs
import Percolator.Verify.TypedInsCpiNonVacuity
import Percolator.Verify.TypedInsExitLiveness
import Percolator.Verify.TypedInsSlippageAndNoSat
import Percolator.Verify.TypedInsuranceSpecs
import Percolator.Verify.TypedKernelInvMkt
import Percolator.Verify.TypedKernelInvPfl
import Percolator.Verify.TypedKernelSpecs
import Percolator.Verify.TypedLiqEnv4
import Percolator.Verify.TypedLiqId
import Percolator.Verify.TypedLiqMeta
import Percolator.Verify.TypedLiqMode1
import Percolator.Verify.TypedLiqPhases
import Percolator.Verify.TypedMatcherSpecs
import Percolator.Verify.TypedMigrationBounty
import Percolator.Verify.TypedModuleMathAndIns
import Percolator.Verify.TypedMultiMarketOutageExit
import Percolator.Verify.TypedOracleAdapterSpecs
import Percolator.Verify.TypedOracleAmmSpecs
import Percolator.Verify.TypedOutageExit
import Percolator.Verify.TypedPnlSolvent
import Percolator.Verify.TypedProofBAndD
import Percolator.Verify.TypedRewardModuleSpecs
import Percolator.Verify.TypedSimpleSpecs
import Percolator.Verify.TypedSimpleWire
import Percolator.Verify.TypedTradeAndLiqSpecs
import Percolator.Verify.TypedTradeWire1
import Percolator.Verify.TypedTradeWire2
import Percolator.Verify.TypedTradeWire3
import Percolator.Verify.TypedVaultAmmRewards
import Percolator.Verify.TypedVaultAuditSpecs
import Percolator.Verify.TypedVaultExitLiveness
import Percolator.Verify.TypedVaultSpecs
import Percolator.Verify.TypedVaultWire
import Percolator.Verify.TypedWindDownAndLiveness
import Percolator.Verify.TypedWindDownTrace
open Lean Elab Command

#print axioms Percolator.Verify.TypedCoreUnconditionalExit.core_unconditional_flat_withdraw_after_other_users
#print axioms Percolator.Verify.TypedCoreUnconditionalExit.flat_nondelegated_survives_other_users
#print axioms Percolator.Verify.TypedCoreUnconditionalExit.agaveStep_preserves_flat_nondelegated
#print axioms Percolator.Verify.TypedCoreUnconditionalExit.core_dispatch_preserves_flat_nondelegated
#print axioms Percolator.Verify.TypedCoreNoninterference.core_full_flat_withdraw_of_endpoint
#print axioms Percolator.Verify.TypedCoreNoninterference.globalInv_does_not_imply_backing
#print axioms Percolator.Verify.TypedCoreNoninterference.unbacked_model_no_positive_withdraw
#print axioms Percolator.Verify.TypedVaultExitLiveness.pv_exit_gate_zero_im
#print axioms Percolator.Verify.TypedVaultExitLiveness.pv_exit_cap_constructive
#print axioms Percolator.Verify.TypedVaultExitLiveness.pv_amm_unwind_reaches_zero_im
#print axioms Percolator.Verify.TypedVaultExitLiveness.pv_trace_sequential_redemptions_solvent
#print axioms Percolator.Verify.TypedInsExitLiveness.ins_trace_sequential_redemptions_solvent
#print axioms Percolator.Verify.TypedInsExitLiveness.ins_resolved_redemption_nav
#print axioms Percolator.Verify.TypedInsExitLiveness.ins_settled_active_front_zero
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
  let r ← match env.find? c with
    | some (.axiomInfo v) => return merge #[c] (← deps v.type)
    | some (.defnInfo v) => return merge (← deps v.type) (← deps v.value)
    | some (.thmInfo v) => return merge (← deps v.type) (← deps v.value)
    | some (.opaqueInfo v) => return merge (← deps v.type) (← deps v.value)
    | some (.inductInfo v) => do
        let mut a ← deps v.type
        for ct in v.ctors do a := merge a (← walk env ct)
        return a
    | some (.ctorInfo v) => deps v.type
    | some (.recInfo v) => deps v.type
    | _ => return #[]
  modify (·.insert c r)
  return r
end BVAudit

#eval show CommandElabM Unit from do
  let env := (← getEnv).setExporting false
  let names := env.constants.toList.filterMap fun (nm, _) =>
    let root := nm.getRoot
    if root == `Percolator || root == `LeanSVM then some nm else none
  let nThm := names.filter (fun n => match env.find? n with | some (.thmInfo _) => true | _ => false) |>.length
  let (results, _) := (names.mapM (fun n => do return (n, ← BVAudit.walk env n))).run {}
  let std : Array Name := #[``propext, ``Classical.choice, ``Quot.sound]
  let mut union : Array Name := #[]
  let mut example_ : Array (Name × Name) := #[]
  for (n, axs) in results do
    for a in axs do
      unless union.contains a do
        union := union.push a
        example_ := example_.push (a, n)
  let bad := results.filter fun (_, axs) => axs.any (fun a => !std.contains a)
  logInfo m!"independent walk: {names.length} constants rooted in Percolator/LeanSVM ({nThm} theorems); union of reachable axioms = {union}; first user of each = {example_}; constants using a NON-standard axiom: {bad.length}{if bad.isEmpty then m!"" else m!" e.g. {(bad.take 20).map (·.1)}"}"

#eval show CommandElabM Unit from do
  let env ← getEnv
  let names := env.constants.toList.filterMap fun (nm, _) =>
    let root := nm.getRoot
    if root == `Percolator || root == `LeanSVM then some nm else none
  let impl := names.filter fun n => (Lean.Compiler.implementedByAttr.getParam? env n).isSome
  let ext := names.filter fun n => Lean.isExtern env n
  let newNs := [`Percolator.Verify.TypedCoreUnconditionalExit, `Percolator.Verify.TypedCoreNoninterference,
    `Percolator.Verify.TypedCoreNiSimpleVault, `Percolator.Verify.TypedCoreNiRefreshClaim,
    `Percolator.Verify.TypedCoreNiRefreshClaimSupport, `Percolator.Verify.TypedCoreNiTrade,
    `Percolator.Verify.TypedVaultExitLiveness, `Percolator.Verify.TypedInsExitLiveness]
  let inNew := names.filter fun n => newNs.any (·.isPrefixOf n)
  let thmNew := inNew.filter fun n => match env.find? n with | some (.thmInfo _) => true | _ => false
  logInfo m!"implemented_by on Percolator/LeanSVM constants: {impl.length} {impl.take 20}; extern: {ext.length} {ext.take 20}; constants in the 8 new namespaces: {inNew.length} ({thmNew.length} theorems)"
