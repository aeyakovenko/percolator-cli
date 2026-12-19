import LeanVc.Promise
/-! Behaviour sanity (the model is not vacuous): concrete runs by `#guard` (evaluated), and a negative control. -/
namespace LeanVc

def bytes (n : Nat) (fs : List (Nat × Nat)) : ByteArray :=
  fs.foldl (fun d (o, v) => wr64 d o v) ⟨(List.replicate n (0 : UInt8)).toArray⟩

def PROG : Key := 99
-- keys: 1 pool, 2 receipt, 3 owner, 4 market
def mkDb (S nav rMagic rSh rPool : Nat) : Db := fun k =>
  if k = 1 then ⟨PROG, bytes 168 [(0, POOL), (16, S), (24, 4), (152, 100)]⟩
  else if k = 2 then ⟨PROG, bytes 136 [(0, rMagic), (8, rSh), (16, rPool), (24, 3)]⟩
  else if k = 4 then ⟨7, bytes 464 [(400, nav)]⟩
  else if k = 5 then ⟨8, bytes 8 [(0, 777)]⟩
  else ⟨0, ByteArray.empty⟩
def mkIx (op amt : Nat) : Ix := ⟨PROG, #[1, 2, 3, 4, 5], #[false, true, true, false, false], bytes 17 [(1, amt)] |>.set! 0 (.ofNat op)⟩
/-- outcome: (error code or 0, pool total, receipt shares) -/
def obs (h : H) (e : Env) : Nat × Nat × Nat :=
  match run h e with
  | .error k => (k, 0, 0)
  | .ok db => (0, tot db 1, sh db 2)

-- withdraw: success; underflow (burn > shares); zero burn
#guard obs withdraw ⟨mkIx 2 2000, mkDb 10000 0 RECPT 5000 1⟩ == (0, 8000, 3000)
#guard obs withdraw ⟨mkIx 2 6000, mkDb 10000 0 RECPT 5000 1⟩ == (E_FUNDS, 0, 0)
#guard obs withdraw ⟨mkIx 2 0, mkDb 10000 0 RECPT 5000 1⟩ == (E_PARAMS, 0, 0)
-- deposit: first deposit into a fresh receipt (minted = amount - 1000, total = nav + amount); first deposit too small
#guard obs deposit ⟨mkIx 1 5000, mkDb 0 0 0 0 0⟩ == (0, 5000, 4000)
#guard obs deposit ⟨mkIx 1 1000, mkDb 0 0 0 0 0⟩ == (E_PARAMS, 0, 0)
-- deposit: regular (minted = 3000 * 10000 / 20000 = 1500) into a live receipt
#guard obs deposit ⟨mkIx 1 3000, mkDb 10000 20000 RECPT 5000 1⟩ == (0, 11500, 6500)
-- deposit overflows: receipt shares near 2^64; pool total near 2^64; receipt names another pool
#guard obs deposit ⟨mkIx 1 3000, mkDb 10000 20000 RECPT (W - 100) 1⟩ == (E_OVERFLOW, 0, 0)
#guard obs deposit ⟨mkIx 1 100, mkDb (W - 10) (W - 10) RECPT 0 1⟩ == (E_OVERFLOW, 0, 0)
#guard obs deposit ⟨mkIx 1 3000, mkDb 10000 20000 RECPT 5000 9⟩ == (E_POOLMM, 0, 0)
-- request: success (queue fields only: ledger fields unchanged); more shares than held
#guard obs request ⟨mkIx 4 2000, mkDb 10000 20000 RECPT 5000 1⟩ == (0, 10000, 5000)
#guard obs request ⟨mkIx 4 6000, mkDb 10000 20000 RECPT 5000 1⟩ == (E_FUNDS, 0, 0)

/-! NEGATIVE CONTROL: a deposit that credits the receipt but not the pool total does NOT keep the ledger. -/
def depositBad : H := { deposit with writes := deposit.writes.tail }

def eBad : Env := ⟨mkIx 1 20000, mkDb 10000 10000 0 0 0⟩
def postBad : Db := applyW eBad depositBad.writes eBad.db

theorem depositBad_breaks : ¬ Keeps depositBad := by
  intro K
  -- pre-state: pool total 10000, NAV 10000, a fresh (zero-magic) receipt: no live receipt anywhere, so the ledger holds
  have L : Ledger PROG eBad.db := by
    intro p _ rs _ hrs
    cases rs with
    | nil => simp
    | cons r _ =>
      have h := hrs r List.mem_cons_self; unfold eBad mkDb isRec at h; dsimp only at h
      have s1 : (bytes 168 [(0, POOL), (16, 10000), (24, 4), (152, 100)]).size = 168 := by native_decide
      have m2 : rd64 (bytes 136 [(0, 0), (8, 0), (16, 0), (24, 3)]) 0 = 0 := by native_decide
      split at h <;> (try split at h) <;> (try split at h) <;> (try split at h) <;> simp_all [PROG, RECPT]
  -- the bad deposit of 20000 (minted 20000) passes its checks
  have r : run depositBad eBad = .ok postBad := by
    have f : firstFail eBad depositBad.checks = none := by native_decide
    simp only [run, f]; rfl
  -- after it, the live receipt [2] holds 20000 shares against a pool total of 10000
  have hp : isPool PROG (postBad 1) := ⟨by native_decide, by native_decide, by native_decide⟩
  have hr : ∀ x ∈ [(2 : Key)], isRec PROG 1 (postBad x) := by
    intro x hx; simp only [List.mem_singleton] at hx; subst hx
    exact ⟨by native_decide, by native_decide, by native_decide, by native_decide⟩
  have L' := K PROG eBad postBad rfl r L 1 hp [2] (by simp) hr
  have : sh postBad 2 = 20000 := by native_decide
  have : tot postBad 1 = 10000 := by native_decide
  simp at L'; omega
end LeanVc
