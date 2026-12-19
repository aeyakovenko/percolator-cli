import Impl.Bankrupt
import Impl.Fixtures
/-! The bankrupt settle on a fixture (not part of the audit): a long leg (rawBasis 1e9) whose K moved 1e10 against it
(loss 1e9) burns posPnl 1e8, capital 3e8 and lock 2e8; the shortfall 4e8 meets a buffer of 1e8 (bc = 1e8) and 3e8 is
written off. The Dex's buckets keep their total: capital 2e9 -> 1.5e9, residual 0 -> 6e8, buffer 1e8 -> 0. -/
namespace Impl
open Svm

def dbB : Db := fun k =>
  if k = 41 then ⟨PROG, 1, bytesOf 136 [(0, 4, DEX), (88, 8, 2100000000), (96, 8, 2000000000), (128, 8, 100000000)]⟩
  else if k = 42 then ⟨PROG, 1, bytesOf 464 [(0, 4, MARKET), (8, 8, 77), (16, 32, 41), (192, 8, 100000000), (256, 8, 0),
    (400, 8, 100000000)]⟩
  else if k = 43 then ⟨PROG, 1, bytesOf 976 [(0, 4, PFL), (16, 8, 200000000), (24, 32, 41), (88, 8, 300000000),
    (144, 1, 1), (145, 1, 1), (152, 8, 77), (160, 32, 42), (192, 8, 1000000000), (200, 8, 10000000000), (208, 8, 100000000),
    (240, 8, 200000000)]⟩
  else ⟨0, 0, ByteArray.empty⟩
def xB := ixOf #[41, 42, 43] [] [0, 1, 2] [(0, 1, 112)] 1 60
def obsB (ix : Ix) (d : Db) : Nat × List Nat :=
  match coreAll2 idW ix d with
  | .error e => (e, [])
  | .ok p => (0, [rd (p 41).data 88 8, rd (p 41).data 96 8, rd (p 41).data 104 8, rd (p 41).data 112 8, rd (p 41).data 128 8,
                  rd (p 43).data 88 8, rd (p 43).data 16 8, rd (p 43).data 240 8, rd (p 42).data 400 8])
#guard obsB xB dbB == (0, [2100000000, 1500000000, 0, 600000000, 0, 0, 0, 0, 0])

end Impl
