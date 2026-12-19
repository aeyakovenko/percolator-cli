import LeanVc.Bytes
import LeanVc.Attr
/-! Declared handlers: ordered checks with error codes, then field writes evaluated on the pre-state.
Values are wrapping u64 machine arithmetic; branches are value-level `ite`; a check inside a branch arm is a
guarded check `when g c`. -/

namespace LeanVc

abbrev Key := UInt64
structure Acct where
  owner : Key
  data : ByteArray
abbrev Db := Key → Acct

structure Ix where
  prog : Key
  keys : Array Key
  signer : Array Bool
  data : ByteArray

structure Env where
  ix : Ix
  db : Db

def Env.key (e : Env) (i : Nat) : Key := e.ix.keys[i]!
abbrev Env.acct (e : Env) (i : Nat) : Acct := e.db (e.key i)

/-- floor(a * b / c), 0 when c = 0: the mulDiv kernel, kept opaque to the VCs. -/
def mulDivF (a b c : Nat) : Nat := if c = 0 then 0 else a * b / c
/-- the floor spec (available as a hypothesis for non-linear promises; ShareSum does not use it) -/
theorem mulDivF_mul_le (a b c : Nat) : mulDivF a b c * c ≤ a * b := by
  unfold mulDivF; split <;> simp_all [Nat.div_mul_le_self]

mutual
inductive V where
  | lit (n : Nat) | fld (i o : Nat) | arg (o : Nat) | key (i : Nat)
  | add (a b : V) | sub (a b : V) | mulDiv (a b c : V) | ite (c : C) (x y : V)
inductive C where
  | signer (i : Nat) | owned (i : Nat) | lenEq (i n : Nat) | lenGe (i n : Nat) | distinct (i j : Nat)
  | noCarry (a b : V) | noBorrow (a b : V) | mdFits (a b c : V) | le (a b : V) | eq (a b : V)
  | not (c : C) | when (g c : C)
end

mutual
/-- machine evaluation: u64, wrapping -/
def eval (e : Env) : V → Nat
  | .lit n => n % W
  | .fld i o => rd64 (e.acct i).data o
  | .arg o => rd64 e.ix.data o
  | .key i => (e.key i).toNat
  | .add a b => (eval e a + eval e b) % W
  | .sub a b => (eval e a + (W - eval e b)) % W
  | .mulDiv a b c => mulDivF (eval e a) (eval e b) (eval e c) % W
  | .ite c x y => if evalC e c then eval e x else eval e y
def evalC (e : Env) : C → Bool
  | .signer i => e.ix.signer[i]!
  | .owned i => (e.acct i).owner == e.ix.prog
  | .lenEq i n => (e.acct i).data.size == n
  | .lenGe i n => decide (n ≤ (e.acct i).data.size)
  | .distinct i j => e.key i != e.key j
  | .noCarry a b => decide (eval e a + eval e b < W)
  | .noBorrow a b => decide (eval e b ≤ eval e a)
  | .mdFits a b c => decide (mulDivF (eval e a) (eval e b) (eval e c) < W)
  | .le a b => decide (eval e a ≤ eval e b)
  | .eq a b => eval e a == eval e b
  | .not c => !evalC e c
  | .when g c => !evalC e g || evalC e c
end

structure H where
  checks : List (C × Nat)
  writes : List (Nat × Nat × V)

def firstFail (e : Env) : List (C × Nat) → Option Nat
  | [] => none
  | (c, k) :: cs => if evalC e c then firstFail e cs else some k

def upd (db : Db) (k : Key) (o v : Nat) : Db :=
  fun k' => if k' = k then { db k with data := wr64 (db k).data o v } else db k'

/-- all writes are evaluated on the pre-state `e`, then applied in order -/
def applyW (e : Env) : List (Nat × Nat × V) → Db → Db
  | [], db => db
  | (i, o, v) :: ws, db => applyW e ws (upd db (e.key i) o (eval e v))

def run (h : H) (e : Env) : Except Nat Db :=
  match firstFail e h.checks with
  | some k => .error k
  | none => .ok (applyW e h.writes e.db)

def Ok (e : Env) (cs : List (C × Nat)) : Prop := ∀ c ∈ cs, evalC e c.1 = true

theorem firstFail_none {e : Env} : ∀ {cs}, firstFail e cs = none → Ok e cs
  | [], _ => by simp [Ok]
  | (c, k) :: cs, h => by
    unfold firstFail at h; split at h
    · intro x hx; cases hx with
      | head => assumption
      | tail _ hx => exact firstFail_none h x hx
    · cases h

/-- THE VC ENTRY: a successful run passed every check and its post-state is the declared writes. -/
theorem run_ok {h : H} {e : Env} {db' : Db} (r : run h e = .ok db') : Ok e h.checks ∧ db' = applyW e h.writes e.db := by
  unfold run at r; split at r
  · cases r
  · cases r; exact ⟨firstFail_none (by assumption), rfl⟩

theorem eval_lt (e : Env) (v : V) : eval e v < W := by
  cases v <;> simp only [eval] <;> (try split) <;> first
    | exact Nat.mod_lt _ (by decide) | exact rd64_lt _ _ | exact UInt64.toNat_lt _ | exact eval_lt e _
termination_by sizeOf v
decreasing_by all_goals simp_wf <;> omega

end LeanVc
