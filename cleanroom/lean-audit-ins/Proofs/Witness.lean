import Proofs.Live
import Impl.Fixtures
/-! Non-vacuity witnesses: concrete fixtures (Impl.Fixtures), checks and reads by kernel evaluation (no native code). -/
namespace Proofs
open Svm Impl Audit

set_option maxRecDepth 100000

theorem core_idW (ix : Ix) (d : Db) : CoreAccepts idW ix d := fun _ _ _ _ _ _ => ⟨_, rfl⟩

/-- a run against the do-nothing world: the effects -/
theorem run_idW {h : H} {ix : Ix} {db : Db} (hf : firstFail ix db h.checks = none)
    (ht : ∀ g t accs n ds, h.cpi = some (g, t, accs, n, ds) → ix.key t ≠ ix.prog) :
    run idW h ix db = .ok (applyE ix db h.effs (base h ix db)) := by
  unfold run; rw [hf]; simp only
  split
  · rfl
  · next g t accs n ds hc => split
                             · rw [if_neg (ht g t accs n ds hc)]; rfl
                             · rfl

/-- a state with one pool and at most one receipt (which fits in the pool total) satisfies the ledger -/
theorem ledger_of_one {p q0 r0 : Key} {d : Db} (hq : ∀ q, isPool p (d q) → q = q0) (hr : ∀ r q, isRec p q (d r) → r = r0)
    (hs : sh (d r0) ≤ tot (d q0)) : Ledger p d := by
  intro q hq' rs nd hrs
  have := hq q hq'; subst this
  match rs, nd, hrs with
  | [], _, _ => simp
  | [a], _, h => have := hr a _ (h a (by simp)); subst this; simpa using hs
  | a :: b :: _, nd, h =>
    have e := (hr a _ (h a (by simp))).trans (hr b _ (h b (by simp))).symm
    exact absurd (by simp [e]) (List.nodup_cons.1 nd).1

/-- in the fixtures only key 1 can be a pool and only key 2 a receipt -/
theorem fx_shape (f : Fx) : (∀ q, isPool PROG (Impl.db f q) → q = 1) ∧ (∀ r q, isRec PROG q (Impl.db f r) → r = 2) := by
  constructor
  · intro q hq; unfold isPool Impl.db at hq; split at hq
    · assumption
    · split at hq
      · have := hq.2.1; simp [size_bytesOf] at this
      · split at hq
        · exact absurd hq.1 (by simp [PROG])
        · split at hq
          · exact absurd hq.1 (by simp [PROG])
          · exact absurd hq.1 (by simp [PROG])
  · intro r q h; unfold Impl.db at h; split at h
    · have := h.2.1; simp [size_bytesOf] at this
    · split at h
      · assumption
      · split at h
        · exact absurd h.1 (by simp [PROG])
        · split at h
          · exact absurd h.1 (by simp [PROG])
          · exact absurd h.1 (by simp [PROG])

theorem fx_ledger (f : Fx) (hs : sh (Impl.db f 2) ≤ tot (Impl.db f 1)) : Ledger PROG (Impl.db f) :=
  ledger_of_one (fx_shape f).1 (fx_shape f).2 hs

theorem fx_inv (f : Fx) (hs : sh (Impl.db f 2) ≤ tot (Impl.db f 1)) (hp : isPool PROG (Impl.db f 1))
    (hq : keyAt (Impl.db f 2) 16 = 1) : Inv PROG (Impl.db f) :=
  ⟨fx_ledger f hs, fun q h => by rw [(fx_shape f).1 q h]; show 0 < 1; decide,
   fun r q h => by have := (fx_shape f).2 r q h; subst this; rw [← h.2.2.2, hq]; exact hp⟩

-- a genesis: no module account; the InitPool instruction
def gDb : Db := fun k =>
  if k = 21 then ⟨0, 10000000000, ByteArray.empty⟩
  else if k = 5 then ⟨10, 1, bytesOf 464 [(0, 4, MARKET), (8, 8, 77), (16, 32, 4), (368, 32, 20)]⟩
  else if k = 4 then ⟨10, 1, bytesOf 136 [(0, 4, DEX), (8, 32, 7)]⟩
  else ⟨0, 0, ByteArray.empty⟩
def gIx : Ix := ⟨PROG, #[20, 21, 5, 4, 7, 10, 0], #[false, true, false, false, false, false, false],
  #[true, true, false, false, false, false, false], bytesOf 18 [(0, 1, 0), (1, 1, 255), (2, 8, 0), (10, 8, 2500000)], 50⟩
theorem g_none : ∀ k, (gDb k).owner ≠ PROG := by
  intro k; unfold gDb; split
  · decide
  · split
    · decide
    · split <;> decide
theorem ins_init : ins idW gIx gDb = .ok (applyE gIx gDb initPool.effs (base initPool gIx gDb)) := by
  unfold ins; rw [if_neg (by decide +kernel), show rd gIx.data 0 1 = 0 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by simp [initPool] at hc

-- the fixtures
def fW : Db := Impl.db { delay := 100, rPend := 3000, rUnlock := 60 }
def xW : Ix := ixOf 2 2000 60
def f0 : Db := Impl.db {}
def x0 : Ix := ixOf 2 2000 50
def fR : Db := Impl.db { delay := 100 }
def xR : Ix := ixOf 4 2000 50 #[1, 2, 3, 5]
def xW2 : Ix := ixOf 2 2000 150
def xD : Ix := ixOf 1 3000 50
def fC : Db := Impl.db { rSh := 0 }
def xC : Ix := ixOf 3 0 50 #[2, 3]

theorem ins_wd : ins idW xW fW = .ok (applyE xW fW withdraw.effs fW) := by
  unfold ins; rw [if_neg (by decide +kernel), show rd xW.data 0 1 = 2 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by simp [withdraw] at hc; rw [← hc.2.1]; decide +kernel
theorem ins_dep : ins idW xD f0 = .ok (applyE xD f0 deposit.effs f0) := by
  unfold ins; rw [if_neg (by decide +kernel), show rd xD.data 0 1 = 1 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by simp [deposit] at hc; rw [← hc.2.1]; decide +kernel
theorem ins_cl : ins idW xC fC = .ok (applyE xC fC close.effs fC) := by
  unfold ins; rw [if_neg (by decide +kernel), show rd xC.data 0 1 = 3 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by simp [close] at hc

theorem LW : Ledger PROG fW := fx_ledger _ (by decide +kernel)
theorem IW : Inv PROG fW := fx_inv _ (by decide +kernel) (by unfold isPool; decide +kernel) (by decide +kernel)
theorem lW : live PROG (fW 2) := live_iff.2 (by decide +kernel)
theorem dW : sh (applyE xW fW withdraw.effs fW 2) < sh (fW 2) := by decide +kernel
theorem nv1 : ∃ W p db post, Inv p db ∧ Reach W p (ins W) db post ∧ ∃ q, isPool p (db q) ∧ tot (post q) ≠ tot (db q) :=
  ⟨idW, PROG, fW, _, IW, .own xW (.refl _) rfl ins_wd, 1, by unfold isPool; decide +kernel, by decide +kernel⟩
theorem nvG : ∃ W p ix db post, (∀ k, (db k).owner ≠ p) ∧ okRun W p ix db post ∧ opOf ix = 0 ∧ Reach W p (ins W) db post :=
  ⟨idW, PROG, gIx, gDb, _, g_none, ⟨rfl, ins_init⟩, by decide +kernel, .own gIx (.refl _) rfl ins_init⟩
theorem nv2 : ∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 2 ∧ tot (post (ix.key 0)) ≠ tot (db (ix.key 0)) :=
  ⟨idW, PROG, xW, fW, _, ⟨rfl, ins_wd⟩, by decide +kernel, by decide +kernel⟩
theorem nv3 : ∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 1 ∧ tot (post (ix.key 0)) ≠ tot (db (ix.key 0)) :=
  ⟨idW, PROG, xD, f0, _, ⟨rfl, ins_dep⟩, by decide +kernel, by decide +kernel⟩
theorem nv4 : ∃ W p ix db post, okRun W p ix db post ∧ ∃ k, live p (db k) ∧ (post k).data ≠ (db k).data :=
  ⟨idW, PROG, xW, fW, _, ⟨rfl, ins_wd⟩, 2, lW, fun e => by have := dW; simp only [sh] at this; rw [e] at this; omega⟩
theorem nv5 : ∃ W p ix db post, okRun W p ix db post ∧ ∃ k, live p (db k) ∧ sh (post k) < sh (db k) ∧
    u64At (db (keyAt (db k) 16)) 152 ≠ 0 :=
  ⟨idW, PROG, xW, fW, _, ⟨rfl, ins_wd⟩, 2, lW, dW, by decide +kernel⟩
theorem nv6 : ∃ W p ix db post, okRun W p ix db post ∧ ∃ k, live p (db k) ∧ ¬ live p (post k) :=
  ⟨idW, PROG, xC, fC, _, ⟨rfl, ins_cl⟩, 2, live_iff.2 (by decide +kernel), fun h => by have := live_iff.1 h; revert this; decide +kernel⟩
theorem nv7 : ∃ W p ix db, Ledger p db ∧ WdOk p ix db ∧ u64At (db (ix.key 0)) 152 ≠ 0 ∧ CoreAccepts W ix db :=
  ⟨idW, PROG, xW, fW, LW, by unfold WdOk WdBase isPool; dsimp only; decide +kernel, by decide +kernel, core_idW _ _⟩
theorem nv8 : ∃ W p ix db, Ledger p db ∧ WdBase p ix db ∧ u64At (db (ix.key 0)) 152 = 0 ∧ u64At (db (ix.key 1)) 88 = 0 ∧
    CoreAccepts W ix db :=
  ⟨idW, PROG, x0, f0, fx_ledger _ (by decide +kernel), by unfold WdBase isPool; dsimp only; decide +kernel, by decide +kernel,
    by decide +kernel, core_idW _ _⟩
theorem nv9 : ∃ W p ixR ixW db, Ledger p db ∧ ReqOk p ixR db ∧ WdBase p ixW db ∧ ixW.key 0 = ixR.key 0 ∧ ixW.key 1 = ixR.key 1 ∧
    burnOf ixW ≤ burnOf ixR ∧ ixR.slot + u64At (db (ixR.key 0)) 152 ≤ ixW.slot ∧ ∀ d, CoreAccepts W ixW d :=
  ⟨idW, PROG, xR, xW2, fR, fx_ledger _ (by decide +kernel), by unfold ReqOk isPool; dsimp only; decide +kernel,
    by unfold WdBase isPool; dsimp only; decide +kernel, rfl, rfl, by decide +kernel, by decide +kernel, fun d => core_idW _ d⟩

theorem nv : NV := ⟨nv1, nvG, nv2, nv3, nv4, nv5, nv6, nv7, nv8, nv9⟩

end Proofs
