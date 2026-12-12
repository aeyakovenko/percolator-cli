import Percolator.Core.Dispatch
import LeanSVM.Verify
open LeanSVM LeanSVM.Verify Percolator

namespace BV
/-- Deterministic test key: sha256 of a label (not a PDA). -/
def key (s : String) : Pubkey := bytesToPubkey (LeanSVM.Sha256.hash s.toUTF8.toList)

def findPda (seeds : List (List UInt8)) (prog : Pubkey) : Pubkey × UInt8 := Id.run do
  for i in [0:256] do
    let b : UInt8 := (255 - i).toUInt8
    let d := LeanSVM.Sha256.hash (seeds.foldr (· ++ ·) [] ++ [b] ++ pubkeyToBytes prog ++ pdaMarkerBytes)
    if LeanSVM.Ed25519.isOffCurveBytes d then return (bytesToPubkey d, b)
  return (Pubkey.zero, 0)

def mkChain (accs : List ChainAcct) (slot : UInt64 := 100) : Chain where
  accts := fun k => accs.find? (fun a => a.key == k)
  slot := slot
  keysConsistent := by
    intro k a h
    have := List.find?_some h
    simpa using this

def bytesOf (n : Nat) : ByteArray := ⟨Array.replicate n 0⟩
def le64 (v : UInt64) : List UInt8 := (List.range 8).map fun i => (v >>> (8 * i).toUInt64).toUInt8
def setBytes (b : ByteArray) (off : Nat) (xs : List UInt8) : ByteArray := Id.run do
  let mut r := b
  for (x, i) in xs.zip (List.range xs.length) do r := r.set! (off + i) x
  return r
def mintData (dec : UInt8) (auth : Pubkey) : ByteArray :=
  let b := setBytes (bytesOf 82) 0 [1,0,0,0]
  let b := setBytes b 4 (pubkeyToBytes auth)
  let b := b.set! 44 dec
  b.set! 45 1
def tokData (mint owner : Pubkey) (amt : UInt64) : ByteArray :=
  let b := setBytes (bytesOf 165) 0 (pubkeyToBytes mint)
  let b := setBytes b 32 (pubkeyToBytes owner)
  let b := setBytes b 64 (le64 amt)
  b.set! 108 1

def PROG := key "percolator"
def MINT := key "usdc-mint"
def PAYER := key "payer"
def DEX := key "dex"
def VPDA := findPda [[0x64,0x76,0x6c,0x74], pubkeyToBytes DEX] PROG

def c0 : Chain := mkChain [
  { key := MINT, owner := splTokenProgId, lamports := 1_461_600, data := mintData 6 PAYER },
  { key := PAYER, owner := systemProgId, lamports := 10_000_000_000, data := ByteArray.empty },
  { key := DEX, owner := PROG, lamports := 2_000_000, data := bytesOf 136 },
  { key := splTokenProgId, owner := key "loader", lamports := 1, data := ByteArray.empty, executable := true },
  { key := systemProgId, owner := key "native", lamports := 1, data := ByteArray.empty, executable := true } ]

def ixInitDex : ByteArray := ⟨#[0, VPDA.2, 6, 0] ++ (le64 2_039_280).toArray⟩
def metasInitDex : List TxAccMeta := [⟨DEX, true⟩, ⟨PAYER, true⟩, ⟨MINT, false⟩, ⟨VPDA.1, true⟩,
  ⟨splTokenProgId, false⟩, ⟨systemProgId, false⟩]
end BV
open BV in
#eval show IO Unit from do
  let t0 ← IO.monoMsNow
  let s := serializeTxWithCpi c0 metasInitDex [PAYER] ixInitDex PROG defaultCpiHandler
  match Percolator.Core.dispatch ACC_MEM_LO s with
  | .ok () sp =>
    let c1 := commitTx c0 metasInitDex [PAYER] sp
    let v := c1.acctOrEmpty VPDA.1
    IO.println s!"InitDex OK; vault owner==spl {v.owner == splTokenProgId} size {v.data.size} lamports {v.lamports}; dex magic byte0 {(c1.acctOrEmpty DEX).data.get! 0}"
  | .err e _ => IO.println s!"InitDex ERR {repr e}"
  let t1 ← IO.monoMsNow
  IO.println s!"took {t1 - t0} ms"
