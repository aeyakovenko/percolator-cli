import Svm.Bytes
/-! The generic SVM base: accounts, instructions, declared handlers (checks with error codes, field effects evaluated on
the pre-state, one optional CPI), the runtime ownership rule for other programs, and the world trace. -/
namespace Svm

abbrev Key := BitVec 256
structure Acct where
  owner : Key
  lamports : Nat
  data : ByteArray
abbrev Db := Key → Acct

structure Ix where
  prog : Key
  keys : Array Key
  signer : Array Bool
  writable : Array Bool
  data : ByteArray
  slot : Nat

def Ix.key (ix : Ix) (i : Nat) : Key := ix.keys.getD i 0
/-- `k` signed the instruction -/
def Ix.signs (ix : Ix) (k : Key) : Prop := ∃ i : Nat, ix.keys[i]? = some k ∧ ix.signer[i]? = some true

abbrev W64 : Nat := 2 ^ 64
/-- floor(a * b / c) (0 when c = 0) -/
def mulDiv (a b c : Nat) : Nat := a * b / c

mutual
/-- values: reads of the pre-state and the instruction, u64 machine arithmetic (wrapping), branches -/
inductive V where
  | lit (n : Nat) | fld (i o w : Nat) | lam (i : Nat) | owner (i : Nat) | dlen (i : Nat)
  | arg (o w : Nat) | ixlen | key (i : Nat) | prog | slot
  | add (a b : V) | sub (a b : V) | mulDiv (a b c : V) | half (a : V) | odd (a : V) | ite (c : C) (a b : V)
/-- checks -/
inductive C where
  | signer (i : Nat) | writable (i : Nat) | nodup (n : Nat) | nAccsGe (n : Nat)
  | noCarry (a b : V) | mdFits (a b c : V) | le (a b : V) | eq (a b : V) | not (c : C) | and (c d : C) | or (c d : C)
end

mutual
def eval (ix : Ix) (db : Db) : V → Nat
  | .lit n => n
  | .fld i o w => rd (db (ix.key i)).data o w
  | .lam i => (db (ix.key i)).lamports
  | .owner i => (db (ix.key i)).owner.toNat
  | .dlen i => (db (ix.key i)).data.size
  | .arg o w => rd ix.data o w
  | .ixlen => ix.data.size
  | .key i => (ix.key i).toNat
  | .prog => ix.prog.toNat
  | .slot => ix.slot
  | .add a b => (eval ix db a + eval ix db b) % W64
  | .sub a b => (eval ix db a + (W64 - eval ix db b)) % W64
  | .mulDiv a b c => mulDiv (eval ix db a) (eval ix db b) (eval ix db c) % W64
  | .half a => eval ix db a / 2
  | .odd a => eval ix db a % 2
  | .ite c a b => if evalC ix db c then eval ix db a else eval ix db b
def evalC (ix : Ix) (db : Db) : C → Bool
  | .signer i => ix.signer.getD i false
  | .writable i => ix.writable.getD i false
  | .nodup n => (List.range n).all fun i => (List.range n).all fun j => i == j || ix.key i != ix.key j
  | .nAccsGe n => decide (n ≤ ix.keys.size)
  | .noCarry a b => decide (eval ix db a + eval ix db b < W64)
  | .mdFits a b c => decide (mulDiv (eval ix db a) (eval ix db b) (eval ix db c) < W64)
  | .le a b => decide (eval ix db a ≤ eval ix db b)
  | .eq a b => eval ix db a == eval ix db b
  | .not c => !evalC ix db c
  | .and c d => evalC ix db c && evalC ix db d
  | .or c d => evalC ix db c || evalC ix db d
end

/-- effects: a `w`-byte data field write, a lamport write -/
inductive E where
  | put (i o w : Nat) (v : V)
  | lam (i : Nat) (v : V)

/-- a declared handler: checks (first failure = its code), effects, an optional CPI (condition, program account index,
account indices, data length, data fields (offset, width, value)) -/
structure H where
  checks : List (C × Nat)
  effs : List E
  cpi : Option (C × Nat × List Nat × Nat × List (Nat × Nat × V)) := none
  /-- account `i` created first, owned by the program with `n` zero bytes (the System program's allocate + assign, signed
  by the program) -/
  create : Option (Nat × Nat) := none

def firstFail (ix : Ix) (db : Db) : List (C × Nat) → Option Nat
  | [] => none
  | (c, e) :: cs => if evalC ix db c then firstFail ix db cs else some e

def upd (db : Db) (k : Key) (f : Acct → Acct) : Db := fun k' => if k' = k then f (db k) else db k'

/-- one effect, its value read from the pre-state `db0` -/
def ap1 (ix : Ix) (db0 : Db) : E → Db → Db
  | .put i o w v, db => upd db (ix.key i) fun a => { a with data := wr a.data o w (eval ix db0 v) }
  | .lam i v, db => upd db (ix.key i) fun a => { a with lamports := eval ix db0 v }

/-- the effects, applied in order -/
def applyE (ix : Ix) (db0 : Db) : List E → Db → Db
  | [], db => db
  | e :: es, db => applyE ix db0 es (ap1 ix db0 e db)

/-- `n` zero bytes with the fields (offset, width, value) written -/
def bytesOf (n : Nat) (fs : List (Nat × Nat × Nat)) : ByteArray :=
  fs.foldl (fun d f => wr d f.1 f.2.1 f.2.2) ⟨Array.replicate n 0⟩

/-- the state the effects start from: the created account, if any -/
def base (h : H) (ix : Ix) (db : Db) : Db :=
  match h.create with
  | none => db
  | some (i, n) => upd db (ix.key i) fun a => { a with owner := ix.prog, data := ⟨Array.replicate n 0⟩ }

/-- the instruction a CPI passes -/
def cpiIx (ix : Ix) (db : Db) (t : Nat) (accs : List Nat) (n : Nat) (ds : List (Nat × Nat × V)) : Ix :=
  { prog := ix.key t, keys := (accs.map ix.key).toArray, signer := (accs.map fun i => ix.signer.getD i false).toArray
    writable := (accs.map fun i => ix.writable.getD i false).toArray, data := bytesOf n (ds.map fun d => (d.1, d.2.1, eval ix db d.2.2))
    slot := ix.slot }

/-- THE RUNTIME OWNERSHIP RULE for a program `q`: accounts it does not own keep their owner and data and lose no
lamports, and an account whose owner changes ends with zeroed data -/
def OwnRule (q : Key) (db post : Db) : Prop :=
  ∀ k, ((db k).owner ≠ q → (post k).owner = (db k).owner ∧ (post k).data = (db k).data ∧ (db k).lamports ≤ (post k).lamports) ∧
       ((post k).owner ≠ (db k).owner → ∀ j, bt (post k).data j = 0)

/-- the other programs: any behaviour within the ownership rule -/
def World := (q : Key) → { f : Ix → Db → Except Nat Db // ∀ ix db post, f ix db = .ok post → OwnRule q db post }

/-- one declared handler run; a CPI into the running program itself is not modelled (it fails) -/
def run (Wd : World) (h : H) (ix : Ix) (db : Db) : Except Nat Db :=
  match firstFail ix db h.checks with
  | some e => .error e
  | none =>
    let db1 := applyE ix db h.effs (base h ix db)
    match h.cpi with
    | none => .ok db1
    | some (g, t, accs, n, ds) =>
      if evalC ix db g then
        (if ix.key t = ix.prog then .error 0 else (Wd (ix.key t)).1 (cpiIx ix db t accs n ds) db1)
      else .ok db1

/-- THE WORLD TRACE: instructions of program `p` (run by `prg`), of every other program (within the ownership rule),
and the runtime's reaping of empty accounts -/
inductive Reach (Wd : World) (p : Key) (prg : Ix → Db → Except Nat Db) : Db → Db → Prop
  | refl (db) : Reach Wd p prg db db
  | own {db mid post} (ix : Ix) : Reach Wd p prg db mid → ix.prog = p → prg ix mid = .ok post → Reach Wd p prg db post
  | other {db mid post} (q : Key) (ix : Ix) : Reach Wd p prg db mid → q ≠ p → (Wd q).1 ix mid = .ok post →
      Reach Wd p prg db post
  /-- the runtime reaps accounts left with 0 lamports (owner: the system program 0, no data) -/
  | reap {db mid} : Reach Wd p prg db mid →
      Reach Wd p prg db fun k => if (mid k).lamports = 0 then ⟨0, 0, ByteArray.empty⟩ else mid k

end Svm
