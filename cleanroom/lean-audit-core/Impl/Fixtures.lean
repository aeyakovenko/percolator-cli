import Impl.Core
/-! Behaviour fixtures (`#guard`, evaluated): codes and written fields of the five handlers. Not part of the audit. -/
namespace Impl
open Svm

/-- the other programs accept every CPI and change nothing -/
def idW : World := fun _ => ⟨fun _ db => .ok db, fun _ _ _ h => by cases h; intro k; simp⟩

def PROG : Key := 99
-- keys: 1 dex, 2 mkt, 3 pflA, 4 ownerA, 5 pflB (LP), 6 matcher ctx, 7 matcher program, 8 token program, 9 user token,
-- 10 vault, 11 oracle authority, 12 keeper
structure Fx where
  vb := 20000000000
  tc := 11000000000
  ti := 0
  mark := 100000000
  last := 50
  ins := 0
  oiL := 0
  oiS := 0
  capA := 1000000000
  actA := 0
  sideA := 0
  qtyA := 0
  entA := 0
  capB := 10000000000
  quote := 100000000
  actB := 0
  qtyB := 0
  entB := 0
def leg (act side q e : Nat) : List (Nat × Nat × Nat) := [(144, 1, act), (145, 1, side), (160, 32, 2), (192, 8, q), (200, 8, e)]
def db (f : Fx) : Db := fun k =>
  if k = 1 then ⟨PROG, 1, bytesOf 136 [(0, 4, DEX), (88, 8, f.vb), (96, 8, f.tc), (104, 8, f.ti)]⟩
  else if k = 2 then ⟨PROG, 1, bytesOf 464 [(0, 4, MARKET), (16, 32, 1), (48, 32, 11), (80, 8, f.mark), (88, 8, f.last),
    (112, 8, 100), (128, 8, 1000), (136, 8, 500), (144, 8, 100), (152, 8, 10), (160, 8, 500), (184, 8, f.ins),
    (208, 8, f.oiL), (216, 8, f.oiS)]⟩
  else if k = 3 then ⟨PROG, 1, bytesOf 976 ([(0, 4, PFL), (24, 32, 1), (56, 32, 4), (88, 8, f.capA)] ++ leg f.actA f.sideA f.qtyA f.entA)⟩
  else if k = 5 then ⟨PROG, 1, bytesOf 976 ([(0, 4, PFL), (24, 32, 1), (56, 32, 6), (88, 8, f.capB), (112, 32, 6)] ++ leg f.actB 1 f.qtyB f.entB)⟩
  else if k = 6 then ⟨7, 1, bytesOf 112 [(16, 8, f.quote), (80, 32, 5)]⟩
  else ⟨0, 0, ByteArray.empty⟩
def ixOf (ks : Array Key) (sg wr : List Nat) (d : List (Nat × Nat × Nat)) (n slot : Nat) : Ix :=
  ⟨PROG, ks, (List.range ks.size).toArray.map (sg.contains ·), (List.range ks.size).toArray.map (wr.contains ·), bytesOf n d, slot⟩
def xDep (amt : Nat) := ixOf #[1, 3, 4, 9, 10, 8] [2] [0, 1, 3, 4] [(0, 1, 1), (1, 8, amt)] 9 60
def xOrc (px ps : Nat) := ixOf #[2, 11] [1] [0] [(0, 1, 4), (1, 8, px), (9, 8, ps)] 17 60
def xWd (amt : Nat) (slot : Nat := 60) := ixOf #[1, 3, 4, 2, 9, 10, 8] [2] [0, 1, 4, 5] [(0, 1, 7), (1, 8, amt)] 9 slot
def xLq := ixOf #[1, 2, 3, 12] [3] [0, 1, 2] [(0, 1, 12)] 1 60
def xTr (side q : Nat) := ixOf #[1, 2, 3, 4, 5, 6, 7] [3] [0, 1, 2, 4] [(0, 1, 23), (1, 1, side), (2, 8, q)] 10 60
def obs (ix : Ix) (d : Db) : Nat × List Nat :=
  match core idW ix d with
  | .error e => (e, [])
  | .ok p => (0, [rd (p 1).data 88 8, rd (p 1).data 96 8, rd (p 1).data 104 8, rd (p 2).data 80 8, rd (p 2).data 184 8,
                  rd (p 3).data 88 8, rd (p 3).data 144 1, rd (p 5).data 88 8, rd (p 5).data 144 1])

-- deposit 500: capital, totalCapital and vaultBalance grow by it
#guard obs (xDep 500) (db {}) == (0, [20000000500, 11000000500, 0, 100000000, 0, 1000000500, 0, 10000000000, 0])
-- oracle: within 5 % of the mark; outside; stale publish slot
#guard obs (xOrc 102000000 55) (db {}) == (0, [20000000000, 11000000000, 0, 102000000, 0, 1000000000, 0, 10000000000, 0])
#guard obs (xOrc 110000000 55) (db {}) == (E_CLAMP, [])
#guard obs (xOrc 102000000 50) (db {}) == (E_SAMESLOT, [])
/-- the TOY withdraw (not dispatched: op 7 is the faithful one) -/
def obsT (ix : Ix) (d : Db) : Nat × List Nat :=
  match run idW withdraw ix d with
  | .error e => (e, [])
  | .ok p => (0, [rd (p 1).data 88 8, rd (p 1).data 96 8, rd (p 1).data 104 8, rd (p 2).data 80 8, rd (p 2).data 184 8,
                  rd (p 3).data 88 8, rd (p 3).data 144 1, rd (p 5).data 88 8, rd (p 5).data 144 1])
-- toy withdraw with a 50-unit long at 100 (IM 5e8): 4e8 leaves 6e8, ok; 6e8 leaves 4e8 < IM; stale oracle
def fL : Fx := { actA := 1, qtyA := 50000000, entA := 100000000, oiL := 50000000, oiS := 50000000 }
#guard obsT (xWd 400000000) (db fL) == (0, [19600000000, 10600000000, 0, 100000000, 0, 600000000, 1, 10000000000, 0])
#guard obsT (xWd 600000000) (db fL) == (E_MARGIN, [])
#guard obsT (xWd 400000000 200) (db fL) == (E_STALE, [])
-- liquidate: the mark at 90 (loss 5e8, MM 2.25e8, capital 6e8): equity 1e8 below MM; fee 4.5e7; capital 5.5e7 left
def fQ : Fx := { fL with mark := 90000000, capA := 600000000 }
#guard obs xLq (db fQ) == (0, [20000000000, 10455000000, 545000000, 90000000, 545000000, 55000000, 0, 10000000000, 0])
#guard obs xLq (db fL) == (E_HEALTHY, [])
-- trade: taker long 50 at the quote 100 (fee 5e6 each); quote outside 5 %; margin short
#guard obs (xTr 0 50000000) (db {}) == (0, [20000000000, 10990000000, 10000000, 100000000, 10000000, 995000000, 1, 9995000000, 1])
#guard obs (xTr 0 50000000) (db { quote := 120000000 }) == (E_EXEC, [])
#guard obs (xTr 0 500000000) (db {}) == (E_MARGIN, [])

-- ---- FAITHFUL op 7: keys 21 dex, 22 pfl, 23 owner, 24 dst, 25 mint, 26 vault, TOKEN, 28 market; leg 0 long 50 at
-- the mark 100 (no ADL: raw <= oi), cachedIm = expM(im) = 5e8, cachedMm = 2.5e8 = the leg's lock, header lock 2.5e8,
-- totalIm 5e8, capital 1e9: a withdrawal up to 7.5e8 keeps totalIm <= capital - amt + lock
structure F7 where
  refresh := 60
  cIm := 500000000
  oracleSlot := 50
  postOr := 0
def db7 (f : F7) : Db := fun k =>
  if k = 21 then ⟨PROG, 1, bytesOf 136 [(0, 4, DEX), (6, 1, 6), (8, 32, 25), (40, 32, 26), (88, 8, 20000000000), (96, 8, 11000000000)]⟩
  else if k = 22 then ⟨PROG, 1, bytesOf 976 [(0, 4, PFL), (16, 8, 250000000), (24, 32, 21), (56, 32, 23), (88, 8, 1000000000),
    (104, 8, 500000000), (144, 1, 1), (145, 1, 1), (147, 1, f.postOr), (160, 32, 28), (192, 8, 50000000), (200, 8, 7),
    (216, 8, 250000000), (224, 8, f.cIm), (232, 8, f.refresh), (240, 8, 250000000)]⟩
  else if k = 25 then ⟨TOKEN, 1, ByteArray.empty⟩
  else if k = 26 then ⟨TOKEN, 1, ByteArray.empty⟩
  else if k = 28 then ⟨PROG, 1, bytesOf 464 [(0, 4, MARKET), (16, 32, 21), (80, 8, 100000000), (88, 8, f.oracleSlot), (128, 8, 1000),
    (136, 8, 500), (208, 8, 50000000), (224, 8, 50000000), (256, 8, 7), (296, 8, 1000)]⟩
  else ⟨0, 0, ByteArray.empty⟩
def x7 (amt : Nat) := ixOf #[21, 22, 23, 24, 25, 26, TOKEN, 28] [2] [0, 1, 3, 5] [(0, 1, 7), (1, 8, amt)] 9 60
def obs7 (ix : Ix) (d : Db) : Nat × List Nat :=
  match core idW ix d with
  | .error e => (e, [])
  | .ok p => (0, [rd (p 21).data 88 8, rd (p 21).data 96 8, rd (p 22).data 88 8])
#guard obs7 (x7 700000000) (db7 {}) == (0, [19300000000, 10300000000, 300000000])
#guard obs7 (x7 800000000) (db7 {}) == (E_MARGIN, [])
#guard obs7 (x7 100000000) (db7 { refresh := 59 }) == (E_STALELEG, [])
#guard obs7 (x7 100000000) (db7 { cIm := 400000000 }) == (E_STALELEG, [])
#guard obs7 (x7 100000000) (db7 { oracleSlot := 60 }) == (E_STALELEG, [])
#guard obs7 (x7 100000000) (db7 { oracleSlot := 60, postOr := 1 }) == (0, [19900000000, 10900000000, 900000000])

-- ---- SOLVENCY BREAKS in the toy liquidation: A long 50 at 100 (capital 6e8), B short 50 at 100 (capital 1e9), the vault
-- exactly the total capital, the mark at 85: A's loss 7.5e8 exceeds its capital; liquidating A moves its 6e8 to insurance
-- but leaves B's 7.5e8 gain owed: the slack goes from 0 to -1.5e8
def fS : Fx := { vb := 1600000000, tc := 1600000000, mark := 85000000, oiL := 50000000, oiS := 50000000, capA := 600000000, actA := 1, qtyA := 50000000, entA := 100000000, capB := 1000000000, actB := 1, qtyB := 50000000, entB := 100000000 }
#guard obs xLq (db fS) == (0, [1600000000, 1000000000, 600000000, 85000000, 600000000, 0, 0, 1000000000, 1])

end Impl
