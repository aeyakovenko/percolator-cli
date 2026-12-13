/- OWN audit for percolator-lean d381ea9 (liveness gate; not upstream). The fixed walker of
   ../burn-verify-db65e9d/final/AuditFinal.lean (memo bug fixed, private constants included), unchanged, over
   `Percolator` + EVERY Percolator/Verify/*.lean module of the d381ea9 tree (176 modules generated; root + HygieneCheck + TypedEntrypointDispatch + TypedHygieneCheck EXCLUDED: not built at d381ea9).
   Run: cd /home/ubuntu/build-tree/d381ea9/src && lake env lean <this file>. -/
-- EXCLUDED (not built at d381ea9): import Percolator
-- EXCLUDED (not built at d381ea9): import Percolator.Verify.HygieneCheck
import Percolator.Verify.PureChainInvariants
import Percolator.Verify.PureKernels
import Percolator.Verify.PureLiquidateAndWindDown
import Percolator.Verify.PureTradeCore
import Percolator.Verify.TypedAdlSafety
import Percolator.Verify.TypedAuditIndex
import Percolator.Verify.TypedBufferExitLiveness
import Percolator.Verify.TypedBufferNavAndBounty
import Percolator.Verify.TypedCensorshipBounds
import Percolator.Verify.TypedChainComposition
import Percolator.Verify.TypedChainSums
import Percolator.Verify.TypedCloseAccountExists
import Percolator.Verify.TypedCommitAndSplBridge
import Percolator.Verify.TypedCompanionFixes
import Percolator.Verify.TypedCompanionStrengthened
import Percolator.Verify.TypedCompanionSuite
import Percolator.Verify.TypedComposition
import Percolator.Verify.TypedCoreCpiDischarge
import Percolator.Verify.TypedCoreExactRules
import Percolator.Verify.TypedCoreInsBufLink
import Percolator.Verify.TypedCoreLiveOpsDischarge
import Percolator.Verify.TypedCoreNiRefreshClaim
import Percolator.Verify.TypedCoreNiRefreshClaimSupport
import Percolator.Verify.TypedCoreNiSimpleVault
import Percolator.Verify.TypedCoreNiTrade
import Percolator.Verify.TypedCoreNoninterference
import Percolator.Verify.TypedCoreOwnerScopedNi
import Percolator.Verify.TypedCorePoolNavComplete
import Percolator.Verify.TypedCoreUnconditionalExit
import Percolator.Verify.TypedDustRouting
-- EXCLUDED (not built at d381ea9): import Percolator.Verify.TypedEntrypointDispatch
import Percolator.Verify.TypedEwmaAndOcoSpecs
import Percolator.Verify.TypedFrozenAndGenesis
import Percolator.Verify.TypedGeneralLiveness
import Percolator.Verify.TypedGenesisFlatExit
import Percolator.Verify.TypedGenesisReachable
import Percolator.Verify.TypedGovCpiDisjoint
import Percolator.Verify.TypedGovernanceSpecs
-- EXCLUDED (not built at d381ea9): import Percolator.Verify.TypedHygieneCheck
import Percolator.Verify.TypedIncentivesGenesisSpecs
import Percolator.Verify.TypedIncentivesNotice
import Percolator.Verify.TypedIncentivesSpecs
import Percolator.Verify.TypedInsCoreLiveOpsLaw
import Percolator.Verify.TypedInsCpiForward
import Percolator.Verify.TypedInsCpiNonVacuity
import Percolator.Verify.TypedInsExitLiveness
import Percolator.Verify.TypedInsRequestCloseExists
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
import Percolator.Verify.TypedLiqMultiLegComplete
import Percolator.Verify.TypedLiqMultiLegCover
import Percolator.Verify.TypedLiqMultiLegExists
import Percolator.Verify.TypedLiqMultiLegFinal
import Percolator.Verify.TypedLiqMultiLegMode1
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
import Percolator.Verify.TypedReduceOnlyOffMark
import Percolator.Verify.TypedRewardAccountDbClosure
import Percolator.Verify.TypedRewardAccountDbClosureFinal
import Percolator.Verify.TypedRewardAccountDbComplete
import Percolator.Verify.TypedRewardAccountDbFinal
import Percolator.Verify.TypedRewardAccountDbLiveness
import Percolator.Verify.TypedRewardAccountDbOpPres
import Percolator.Verify.TypedRewardAccountDbTrace
import Percolator.Verify.TypedRewardClaimExists
import Percolator.Verify.TypedRewardClaimTail
import Percolator.Verify.TypedRewardCompiledTrace
import Percolator.Verify.TypedRewardExitLiveness
import Percolator.Verify.TypedRewardFullTrace
import Percolator.Verify.TypedRewardModuleSpecs
import Percolator.Verify.TypedRewardSettleAndTrace
import Percolator.Verify.TypedRewardTraceInv
import Percolator.Verify.TypedSequentialShortfall
import Percolator.Verify.TypedShareLedgerIns
import Percolator.Verify.TypedShareLedgerInsDeposit
import Percolator.Verify.TypedShareLedgerInsWithdraw
import Percolator.Verify.TypedShareLedgerOps
import Percolator.Verify.TypedShareLedgerTrace
import Percolator.Verify.TypedShareLedgerVault
import Percolator.Verify.TypedShareLedgerVaultDeposit
import Percolator.Verify.TypedShareLedgerVaultOps
import Percolator.Verify.TypedShareLedgerVaultTakeover
import Percolator.Verify.TypedShareLedgerVaultTakeoverCommit
import Percolator.Verify.TypedShareLedgerVaultTrace
import Percolator.Verify.TypedShareLedgerVaultWithdraw
import Percolator.Verify.TypedShareLedgerVaultWithdrawCommit
import Percolator.Verify.TypedShareLedgerVaultWithdrawFinal
import Percolator.Verify.TypedSimpleSpecs
import Percolator.Verify.TypedSimpleWire
import Percolator.Verify.TypedToken2022Chain
import Percolator.Verify.TypedToken2022Guard
import Percolator.Verify.TypedToken2022InitFixture
import Percolator.Verify.TypedToken2022Ops
import Percolator.Verify.TypedToken2022Vault
import Percolator.Verify.TypedTradeAndLiqSpecs
import Percolator.Verify.TypedTradeWire1
import Percolator.Verify.TypedTradeWire2
import Percolator.Verify.TypedTradeWire3
import Percolator.Verify.TypedUnwindStutter
import Percolator.Verify.TypedVaultAmmExit
import Percolator.Verify.TypedVaultAmmRewards
import Percolator.Verify.TypedVaultAuditSpecs
import Percolator.Verify.TypedVaultCpiDischarge
import Percolator.Verify.TypedVaultDepositNavPost
import Percolator.Verify.TypedVaultDepositNoDilution
import Percolator.Verify.TypedVaultDepositWitness
import Percolator.Verify.TypedVaultDepositWitnessFinal
import Percolator.Verify.TypedVaultExitLiveness
import Percolator.Verify.TypedVaultOpenDelayedClosure
import Percolator.Verify.TypedVaultOpenDelayedDischarge
import Percolator.Verify.TypedVaultOpenDelayedFinal
import Percolator.Verify.TypedVaultOpenDelayedWitness
import Percolator.Verify.TypedVaultOpenDelayedWitnessRun
import Percolator.Verify.TypedVaultSpecs
import Percolator.Verify.TypedVaultSpotAlignedSufficiency
import Percolator.Verify.TypedVaultWire
import Percolator.Verify.TypedVaultWithdrawCpi
import Percolator.Verify.TypedVaultWithdrawExists
import Percolator.Verify.TypedVaultWithdrawFinal
import Percolator.Verify.TypedVaultWithdrawFull
import Percolator.Verify.TypedVaultWithdrawSpotSafety
import Percolator.Verify.TypedVetoComposition
import Percolator.Verify.TypedWindDownAndLiveness
import Percolator.Verify.TypedWindDownComplete
import Percolator.Verify.TypedWindDownLosingComplete
import Percolator.Verify.TypedWindDownLosingLeg
import Percolator.Verify.TypedWindDownMulti
import Percolator.Verify.TypedWindDownTrace
import Percolator.Verify.TypedWithdrawOpenMultiLeg
import Percolator.Verify.TypedWithdrawQueueNi
import Percolator.Verify.TypedWithdrawQueueNiAgave

open Lean Elab Command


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


