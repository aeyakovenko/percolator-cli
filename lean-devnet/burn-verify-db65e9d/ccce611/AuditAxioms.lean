/- OWN audit (not upstream). (1) `#print axioms` of the TypedMigrationBounty headline theorems and of the lean-svm loader
   theorems. (2) An INDEPENDENT environment-wide axiom walk: our own traversal of the kernel terms (types + values) of
   every constant rooted in `Percolator` or `LeanSVM` -- it does not use Lean's per-olean pre-computed axiom table that
   `#print axioms` reads. Any `sorryAx`, `Lean.ofReduceBool` (native_decide / bv_decide), `Lean.trustCompiler` or
   custom `axiom` reachable from any of them is reported with one example user. -/
import Percolator.Verify.TypedHygieneCheck
open Lean Elab Command

#print axioms Percolator.Verify.TypedMigrationBounty.bounty_core_frozen_and_withdraw_to_migrate
#print axioms LeanSVM.Verify.bpfUpgradeable_frozen_irreversible
#print axioms Percolator.Verify.TypedMigrationBounty.bounty_loader_linked_frozen_upgrade_auth
#print axioms Percolator.Verify.TypedMigrationBounty.bounty_core_readOnly_history_full_capital
#print axioms Percolator.Verify.TypedMigrationBounty.bounty_core_outage_exit_scoped
#print axioms Percolator.Verify.TypedMigrationBounty.bounty_core_multiMarket_outage_exit_scoped
#print axioms Percolator.Verify.TypedMigrationBounty.bounty_pv_sequential_redemptions
#print axioms Percolator.Verify.TypedMigrationBounty.bounty_ins_resolved_front_zero
#print axioms LeanSVM.Verify.loaderLinkedTrace_to_programTrace
#print axioms LeanSVM.Verify.frozen_loaderLinkedTrace_certified_elf_refines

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
