import Lean
/-! THE CHECKER (run by `Check.lean` in every build): directory import rules, Audit's reachable constants, the axioms
of `Proofs.audit_complete`, line counts (Svm split into the part reachable from Audit and the rest), unused Svm. -/
open Lean Elab Command

namespace Svm.Checker

def dirOf (m : Name) : String := match m.components with
  | .str .anonymous s :: _ => s
  | _ => ""
def isCore (m : Name) : Bool := ["Init", "Lean", "Std"].contains (dirOf m)
def allowedDirs : String → List String
  | "Svm" => ["Svm"] | "Impl" => ["Svm", "Impl"] | "Audit" => ["Svm", "Impl", "Audit"]
  | "Proofs" => ["Svm", "Impl", "Audit", "Proofs"] | _ => []
def ourDirs := ["Svm", "Impl", "Audit", "Proofs"]
def srcPath (m : Name) : System.FilePath :=
  System.FilePath.mk (String.intercalate "/" (m.components.map toString) ++ ".lean")

/-- per line: is it code (non-blank, not a comment or docstring line) -/
def codeMask (src : String) : Array Bool := Id.run do
  let mut out := #[]; let mut depth : Int := 0
  for l in src.splitOn "\n" do
    let s : String := l.trimAscii.copy
    let opens : Int := ((s.splitOn "/-").length - 1 : Nat)
    let closes : Int := ((s.splitOn "-/").length - 1 : Nat)
    if depth > 0 then
      depth := depth + opens - closes; out := out.push false
    else if s.startsWith "/-" then
      depth := opens - closes; out := out.push false
    else out := out.push !(s.isEmpty || s.startsWith "--")
  return out

def countCode (mask : Array Bool) : Nat := mask.foldl (fun n b => if b then n + 1 else n) 0

def modOf (env : Environment) (n : Name) : Option Name := env.getModuleIdxFor? n |>.map fun i => env.header.moduleNames[i.toNat]!

/-- walk the constants used by `roots` (definition values; theorem values only when `thmValues`) inside `dirs`; a
constant outside `dirs` and core is reported -/
partial def walk (env : Environment) (roots : List Name) (thmValues : Bool) (dirs : List String) :
    NameSet × List (Name × Name) := Id.run do
  let mut seen : NameSet := {}; let mut stack := roots; let mut bad := []
  while true do
    match stack with
    | [] => break
    | n :: rest =>
      stack := rest
      if seen.contains n then continue
      seen := seen.insert n
      let some ci := env.find? n | continue
      let deps := match ci with
        | .thmInfo t => if thmValues then ci.getUsedConstantsAsSet else t.type.getUsedConstantsAsSet
        | _ => ci.getUsedConstantsAsSet
      for d in deps.toList do
        match modOf env d with
        | some m => if isCore m then pure () else if dirs.contains (dirOf m) then stack := d :: stack else bad := (n, d) :: bad
        | none => stack := d :: stack
  return (seen, bad)

/-- the source line range of a declaration (auxiliary constants map to their parent) -/
partial def rangeOf (n : Name) : CommandElabM (Option (Nat × Nat)) := do
  match ← findDeclarationRanges? n with
  | some r => return some (r.range.pos.line, r.range.endPos.line)
  | none => if n.getPrefix.isAnonymous then return none else rangeOf n.getPrefix

def run (strict : Bool) : CommandElabM Unit := do
  let env ← getEnv
  let report := fun (msg : String) => if strict then logError msg else logWarning msg
  let mods := env.header.moduleNames
  -- (1) import rules
  for i in [0:mods.size] do
    let m := mods[i]!; let d := dirOf m
    if ourDirs.contains d then
      for imp in env.header.moduleData[i]!.imports do
        unless isCore imp.module || (allowedDirs d).contains (dirOf imp.module) do
          report s!"IMPORT RULE: {m} imports {imp.module}"
  -- (2) Audit's reachable constants (proofs inside definitions included) live in Audit / Impl / Svm / core
  let inDir := fun (d : String) => env.constants.toList.filterMap fun (n, _) =>
    match modOf env n with | some m => if dirOf m == d then some n else none | none => none
  let auditC := inDir "Audit"
  let (reach, _) := walk env auditC false ["Svm", "Impl", "Audit"]
  let (_, bad) := walk env auditC true ["Svm", "Impl", "Audit"]
  for (a, b) in bad do report s!"REACH RULE: {a} uses {b} (outside Audit / Impl / Svm / core)"
  -- (3) audit_complete and its axioms
  if (env.find? `Proofs.audit_complete).isNone then report "audit_complete: MISSING"
  else
    let axs ← liftCoreM (collectAxioms `Proofs.audit_complete)
    let okAx := [``propext, ``Quot.sound, ``Classical.choice]
    let badAx := axs.toList.filter fun a => !okAx.contains a
    if badAx.isEmpty then logInfo m!"audit_complete: proved; axioms {axs.toList}"
    else report s!"audit_complete: FORBIDDEN AXIOMS {badAx}"
  -- (4) line counts
  let mut perDir : Std.HashMap String Nat := {}
  let mut masks : Std.HashMap Name (Array Bool) := {}
  for m in mods do
    let d := dirOf m
    if ourDirs.contains d then
      let src ← IO.FS.readFile (srcPath m)
      let mask := codeMask src
      masks := masks.insert m mask
      perDir := perDir.insert d (perDir.getD d 0 + countCode mask)
  -- Svm lines reachable from Audit (union of declaration ranges)
  let mut lines : Std.HashMap Name (Std.HashSet Nat) := {}
  for n in reach.toList do
    if let some m := modOf env n then
      if dirOf m == "Svm" then
        if let some (a, b) ← rangeOf n then
          let mut s := lines.getD m {}
          for l in [a:b+1] do s := s.insert l
          lines := lines.insert m s
  let mut audSvm := 0
  for (m, s) in lines.toList do
    let mask := masks.getD m #[]
    for l in s.toList do if mask.getD (l - 1) false then audSvm := audSvm + 1
  let svm := perDir.getD "Svm" 0; let impl := perDir.getD "Impl" 0; let aud := perDir.getD "Audit" 0
  let chk := countCode (masks.getD `Svm.Checker #[])
  let per := masks.toList.map (fun (m, k) => s!"{m} {countCode k}")
  logInfo m!"LOC: Svm {svm} (reachable from Audit {audSvm}; rest {svm - audSvm}, of which checker {chk}) | Impl {impl} | Audit {aud} | Proofs {perDir.getD "Proofs" 0}\nper module: {per}"
  -- (5) unused Svm / Proofs declarations: no constant reached from Audit or from audit_complete lies in their range
  let (used, _) := walk env (`Proofs.audit_complete :: auditC) true ourDirs
  let mut usedLines : Std.HashSet (Name × Nat) := {}
  for n in used.toList do
    if let some m := modOf env n then
      if let some (a, _) ← rangeOf n then usedLines := usedLines.insert (m, a)
  for d in ["Svm", "Proofs"] do
    let mut unused := #[]
    for n in inDir d do
      if let some m := modOf env n then
        if m != `Svm.Checker then
          if let some r ← findDeclarationRanges? n then
            if !usedLines.contains (m, r.range.pos.line) && !n.isInternal then unused := unused.push n
    unless unused.isEmpty do logWarning m!"UNUSED {d}: {unused}"

elab "#audit_check" : command => run true
elab "#audit_report" : command => run false

end Svm.Checker
