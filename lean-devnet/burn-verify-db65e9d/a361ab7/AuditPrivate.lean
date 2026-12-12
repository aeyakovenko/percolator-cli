import Percolator
import Percolator.Verify.TypedAuditIndex
import Percolator.Verify.TypedHygieneCheck
import Percolator.Verify.TypedVaultExitLiveness
import Percolator.Verify.TypedInsExitLiveness
open Lean Elab Command
#eval show CommandElabM Unit from do
  let env ← getEnv
  let all := env.constants.toList.map (·.1)
  let rooted := all.filter fun nm => nm.getRoot == `Percolator || nm.getRoot == `LeanSVM
  let impl := rooted.filter fun n => (Lean.Compiler.implementedByAttr.getParam? env n).isSome
  let nonCtor := impl.filter fun n => n.getString! != "ctorIdx"
  let comp := rooted.filter fun n => (`LeanSVM.Compiler).isPrefixOf n
  let priv := all.filter fun n => isPrivateName n &&
    (match privateToUserName? n with | some u => u.getRoot == `Percolator || u.getRoot == `LeanSVM | none => false)
  let privThm := priv.filter fun n => match env.find? n with | some (.thmInfo _) => true | _ => false
  let privNew := privThm.filter fun n => match privateToUserName? n with
    | some u => [`Percolator.Verify.TypedCoreNoninterference, `Percolator.Verify.TypedCoreNiSimpleVault,
        `Percolator.Verify.TypedCoreNiRefreshClaim, `Percolator.Verify.TypedCoreNiRefreshClaimSupport,
        `Percolator.Verify.TypedCoreNiTrade, `Percolator.Verify.TypedCoreUnconditionalExit,
        `Percolator.Verify.TypedVaultExitLiveness, `Percolator.Verify.TypedInsExitLiveness,
        `Percolator.Verify.TypedSimpleWire].any (·.isPrefixOf u)
    | none => false
  -- axioms used by private constants (direct walk of each, via collectAxioms)
  let mut bad : Array Name := #[]
  for n in priv do
    let axs ← liftCoreM (Lean.collectAxioms n)
    for a in axs do
      unless [``propext, ``Classical.choice, ``Quot.sound].contains a do bad := bad.push n
  logInfo m!"rooted {rooted.length}; implemented_by {impl.length}, non-ctorIdx: {nonCtor}; LeanSVM.Compiler.* rooted: {comp.length}; private Percolator/LeanSVM constants {priv.length} ({privThm.length} theorems; {privNew.length} in new/changed namespaces); private constants with non-standard axioms: {bad.size} {bad.toList.take 10}"
