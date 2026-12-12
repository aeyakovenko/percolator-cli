/- Self-test of AuditFinal.lean's walker (not upstream): the same walker must flag a planted native_decide, a planted
   sorry, a planted custom axiom, and a planted sorry hidden in a PRIVATE theorem (the new private-constant coverage). -/
import Percolator.Layout
open Lean Elab Command
namespace LeanSVM.BVSelfTest
theorem nd : (2 : Nat) + 2 = 4 := by native_decide
theorem so : (1 : Nat) = 2 := sorry
axiom bogus : False
theorem ax : (1 : Nat) = 2 := bogus.elim
private theorem privSorry : (3 : Nat) = 4 := sorry
end LeanSVM.BVSelfTest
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


-- per-constant view of the planted constants (batch memo shared with the walk above semantics)
#eval show CommandElabM Unit from do
  let env := (← getEnv).setExporting false
  let all := env.constants.toList.filterMap fun (nm, _) =>
    let root := BVAudit.userRoot nm
    if root == `Percolator || root == `LeanSVM then some nm else none
  let (res, _) := (all.mapM (fun n => do return (n, ← BVAudit.walk env n))).run {}
  for (n, r) in res do
    if (`LeanSVM.BVSelfTest).isPrefixOf n || (match privateToUserName? n with | some u => (`LeanSVM.BVSelfTest).isPrefixOf u | none => false) then
      logInfo m!"planted {n} -> {r}"
