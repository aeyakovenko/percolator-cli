import Impl.Fixtures
/-! ABI difftest harness: a case (the AnTT case sets' inputs) and the real ELF's outcome (frozen InsuranceModule ELFs in
the LiteSVM harness, abi/run_elf.py); the model runs the case against a do-nothing Core and must give the same error
code, or on success the same lamports for every account and the same bytes for every module-owned account. -/
namespace Abi
open Svm Impl

def hexVal (c : Char) : Nat := if c.isDigit then c.toNat - 48 else c.toLower.toNat - 87
def hexBytes (s : String) : List Nat :=
  let rec go : List Char → List Nat
    | a :: b :: r => (16 * hexVal a + hexVal b) :: go r
    | _ => []
  go s.toList
def toBA (s : String) : ByteArray := ⟨(hexBytes s).toArray.map UInt8.ofNat⟩
/-- a 32-byte key, little-endian (as the model reads 32-byte key fields) -/
def keyOf (s : String) : Key := BitVec.ofNat 256 ((hexBytes s).foldr (fun b acc => b + 256 * acc) 0)
def hexOf (d : ByteArray) : String :=
  String.join (d.toList.map fun b => let s := (Nat.toDigits 16 b.toNat).asString; if s.length < 2 then "0" ++ s else s)

structure AccIn where
  key : String
  owner : String
  lamports : Nat
  data : String
structure CaseIn where
  name : String
  prog : String
  ixdata : String
  metas : List (String × Bool × Bool)
  slot : Nat
  accts : List AccIn
  /-- the ELF's outcome: an error code, or the post accounts (key, lamports, data or "*" when not module-owned) -/
  expect : Except Nat (List (String × Nat × String))

def mkIx (c : CaseIn) : Ix :=
  { prog := keyOf c.prog, keys := (c.metas.map fun m => keyOf m.1).toArray, signer := (c.metas.map fun m => m.2.1).toArray,
    writable := (c.metas.map fun m => m.2.2).toArray, data := toBA c.ixdata, slot := c.slot }
def mkDb (c : CaseIn) : Db := fun k =>
  match c.accts.find? (fun a => keyOf a.key == k) with
  | some a => ⟨keyOf a.owner, a.lamports, toBA a.data⟩
  | none => ⟨0, 0, ByteArray.empty⟩

def check (c : CaseIn) : Bool :=
  match ins idW (mkIx c) (mkDb c), c.expect with
  | .error e, .error e' => e == e'
  | .ok post, .ok accs => accs.all fun (k, lam, d) => (post (keyOf k)).lamports == lam && (d == "*" || hexOf (post (keyOf k)).data == d)
  | _, _ => false

/-- for the report: the model's outcome -/
def modelOut (c : CaseIn) : String :=
  match ins idW (mkIx c) (mkDb c) with
  | .error e => s!"error {e}"
  | .ok _ => "ok"

end Abi
