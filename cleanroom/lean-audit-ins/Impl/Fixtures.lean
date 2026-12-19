import Impl.Ins
/-! Behaviour fixtures (`#guard`, evaluated): codes and written fields, all five handlers. Not part of the audit. -/
namespace Impl
open Svm

/-- a Core that accepts every CPI and changes nothing -/
def idW : World := fun _ => ⟨fun _ db => .ok db, fun _ _ _ h => by cases h; intro k; simp⟩

def PROG : Key := 99
-- keys: 1 pool, 2 receipt, 3 owner, 4 dex, 5 mkt, 6 tok, 7 mint, 8 vault, TOKEN, 10 perc
def keys10 : Array Key := #[1, 2, 3, 4, 5, 6, 7, 8, TOKEN, 10]
structure Fx where
  kind := 1
  S := 10000
  delay := 0
  rMagic := RECPT
  rSh := 5000
  rPend := 0
  rUnlock := 0
  I := 0
  F := 0
  B := 20000
def db (f : Fx) : Db := fun k =>
  if k = 1 then ⟨PROG, 1, bytesOf 168 [(0, 4, POOL), (5, 1, f.kind), (16, 8, f.S), (24, 32, 10), (56, 32, 4), (88, 32, 5),
    (120, 32, 7), (152, 8, f.delay), (160, 8, 77)]⟩
  else if k = 2 then ⟨PROG, 500, bytesOf 136 [(0, 4, f.rMagic), (8, 8, f.rSh), (16, 32, 1), (48, 32, 3), (88, 8, f.rPend),
    (96, 8, f.rUnlock)]⟩
  else if k = 3 then ⟨0, 1000, ByteArray.empty⟩
  else if k = 5 then ⟨10, 1, bytesOf 464 [(0, 4, MARKET), (6, 2, 10000), (8, 8, 77), (184, 8, f.I), (360, 8, f.F), (400, 8, f.B)]⟩
  else ⟨0, 0, ByteArray.empty⟩
def ixOf (op amt slot : Nat) (ks : Array Key := keys10) : Ix :=
  ⟨PROG, ks, #[false, true, true, false, false, false, false, false, false, false], #[true, true, false, true, true, true, false, true, false, false],
   bytesOf 9 [(0, 1, op), (1, 8, amt)], slot⟩
def obs (ix : Ix) (d : Db) : Nat × List Nat :=
  match ins idW ix d with
  | .error e => (e, [])
  | .ok p => (0, [rd (p 1).data 16 8, rd (p 2).data 8 8, rd (p 2).data 88 8, rd (p 2).data 96 8, rd (p 2).data 0 4,
                  (p 3).lamports, (p 2).lamports])

-- deposit: regular (3000 * 10000 / 20000 = 1500 minted); first deposit into a fresh receipt (minted 5000 - 1000, total
-- nav + amount); first deposit too small; kind 0 with I + F >= 2^64 (half-amount mint: 1500 * 10000 / ceil(..))
#guard obs (ixOf 1 3000 50) (db {}) == (0, [11500, 6500, 0, 0, RECPT, 1000, 500])
#guard obs (ixOf 1 5000 50) (db { S := 0, rMagic := 0, rSh := 777 }) == (0, [25000, 4000, 0, 0, RECPT, 1000, 500])
#guard obs (ixOf 1 1000 50) (db { S := 0, rMagic := 0 }) == (E_PARAMS, [])
#guard obs (ixOf 1 3000 50) (db { kind := 0, I := UM - 10, F := 100 }) == (E_PARAMS, [])
#guard obs (ixOf 1 4000000000000000 50) (db { kind := 0, I := UM - 10, F := 100 }) == (0, [10002, 5002, 0, 0, RECPT, 1000, 500])
#guard obs (ixOf 1 2000000000000000 50) (db { kind := 0, I := 2 ^ 63, F := 2 ^ 63 }) == (0, [10001, 5001, 0, 0, RECPT, 1000, 500])
#guard obs (ixOf 1 3000 50) (db { rSh := UM - 100 }) == (E_OVERFLOW, [])
#guard obs (ixOf 1 3000 50 #[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) (db {}) == (120, [])
-- withdraw: no delay (payout 2000 * 20000 / 10000 > 0, Core CPI); burn > shares; delay on: not matured / matured
#guard obs (ixOf 2 2000 50) (db {}) == (0, [8000, 3000, 0, 0, RECPT, 1000, 500])
#guard obs (ixOf 2 6000 50) (db {}) == (E_FUNDS, [])
#guard obs (ixOf 2 2000 50) (db { delay := 100, rPend := 2000, rUnlock := 60 }) == (513, [])
#guard obs (ixOf 2 2000 60) (db { delay := 100, rPend := 3000, rUnlock := 60 }) == (0, [8000, 3000, 1000, 60, RECPT, 1000, 500])
#guard obs (ixOf 2 2000 60) (db { delay := 100, rPend := 1000, rUnlock := 60 }) == (512, [])
-- request: delay 100 (pending 2000, unlock 150); no delay; a request pending
#guard obs (ixOf 4 2000 50 #[1, 2, 3, 5]) (db { delay := 100 }) == (0, [10000, 5000, 2000, 150, RECPT, 1000, 500])
#guard obs (ixOf 4 2000 50 #[1, 2, 3, 5]) (db {}) == (E_PARAMS, [])
#guard obs (ixOf 4 2000 50 #[1, 2, 3, 5]) (db { delay := 100, rPend := 1 }) == (E_PENDING, [])
-- cancel: clears the request; close: an empty receipt's lamports go to its owner; shares left
#guard obs (ixOf 5 0 50 #[2, 3]) (db { rPend := 2000, rUnlock := 150 }) == (0, [10000, 5000, 0, 0, RECPT, 1000, 500])
#guard obs (ixOf 3 0 50 #[2, 3]) (db { rSh := 0 }) == (0, [10000, 0, 0, 0, CLOSED, 1500, 0])
#guard obs (ixOf 3 0 50 #[2, 3]) (db {}) == (E_SHARES, [])
-- unknown op
#guard obs (ixOf 7 0 50) (db {}) == (E_INSTR, [])

end Impl
