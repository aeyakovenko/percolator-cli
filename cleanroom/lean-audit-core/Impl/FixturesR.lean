import Impl.Bankrupt
import Impl.Fixtures
/-! RefreshLeg (op 10) moving the Dex's buckets, on fixtures (not part of the audit).
REPAY: a long leg (rawBasis 1e9) whose K moved 1e10 against it (loss 1e9) burns posPnl 1e8 and capital 9e8; the 9e8
repays fronting 4e8 (insurance 0 -> 4e8) and the rest 5e8 goes to the residual; capital 2e9 -> 1.1e9.
FRONT: a long leg gaining 1e9 against a realized pool of 3e8: the pool pays 3e8 (residual 3e8 -> 0), insurance fronts
7e8 (1e9 -> 3e8), capital 1e9 -> 2e9. -/
namespace Impl
open Svm

def mktR (pool ins tpp fronted kL : Nat) : Acct := ⟨PROG, 1, bytesOf 464 [(0, 4, MARKET), (6, 2, 10000), (8, 8, 77), (16, 32, 41),
  (80, 8, 1000000), (128, 8, 1000), (136, 8, 500), (176, 8, pool), (184, 8, ins), (192, 8, tpp), (208, 8, 1000000000),
  (224, 8, 1000000000), (256, 8, kL), (360, 8, fronted)]⟩
def pflR (cap ek pp : Nat) : Acct := ⟨PROG, 1, bytesOf 976 [(0, 4, PFL), (24, 32, 41), (88, 8, cap),
  (144, 1, 1), (145, 1, 1), (152, 8, 77), (160, 32, 42), (192, 8, 1000000000), (200, 8, ek), (208, 8, pp)]⟩
def dexR (vault c i r : Nat) : Acct := ⟨PROG, 1, bytesOf 136 [(0, 4, DEX), (88, 8, vault), (96, 8, c), (104, 8, i), (112, 8, r)]⟩
def dbFix (dx mk pf : Acct) : Db := fun k => if k = 41 then dx else if k = 42 then mk else if k = 43 then pf else ⟨0, 0, ByteArray.empty⟩
def dbRp : Db := dbFix (dexR 2000000000 2000000000 0 0) (mktR 0 0 100000000 400000000 0) (pflR 1000000000 10000000000 100000000)
def dbFr : Db := dbFix (dexR 2300000000 1000000000 1000000000 300000000) (mktR 300000000 1000000000 0 0 10000000000) (pflR 0 0 0)
def xR := ixOf #[41, 42, 43] [] [0, 1, 2] [(0, 1, 10)] 1 60
def obsR (d : Db) : Nat × List Nat :=
  match coreAll2 idW xR d with
  | .error e => (e, [])
  | .ok p => (0, [rd (p 41).data 88 8, rd (p 41).data 96 8, rd (p 41).data 104 8, rd (p 41).data 112 8, rd (p 41).data 128 8])
#guard obsR dbRp == (0, [2000000000, 1100000000, 400000000, 500000000, 0])
#guard obsR dbFr == (0, [2300000000, 2000000000, 300000000, 0, 0])

end Impl
