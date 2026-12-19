import Proofs.Rq
import Proofs.Inv
/-! InitPool. -/
namespace Proofs
open Svm Impl Audit

attribute [local irreducible] Svm.rd Svm.mulDiv

theorem in_mem (e : E) (he : e ∈ initPool.effs) : (∃ v, e = .lam 1 v) ∨ (∃ v, e = .lam 0 v) ∨ ∃ o w v, e = .put 0 o w v := by
  simp only [initPool, List.mem_cons, List.not_mem_nil, or_false] at he
  rcases he with h | h | h | h | h | h | h | h | h | h | h | h <;> subst h <;> simp

theorem in_facts {ix : Ix} {db : Db} (ok : Ok ix db initPool.checks) (d1 : Db)
    (hd : d1 = applyE ix db initPool.effs (base initPool ix db)) :
    ix.key 0 ≠ ix.key 1 ∧ (db (ix.key 0)).data.size = 0 ∧
    (∀ k, k ≠ ix.key 0 → (d1 k).data = (db k).data ∧ (d1 k).owner = (db k).owner) ∧
    (∀ k, k ≠ ix.key 0 → k ≠ ix.key 1 → (d1 k).lamports = (db k).lamports) ∧
    ((db (ix.key 1)).data.size = 0 ∨ (d1 (ix.key 1)).lamports = (db (ix.key 1)).lamports) ∧
    (d1 (ix.key 0)).owner = ix.prog ∧ (d1 (ix.key 0)).data.size = 168 ∧ rd (d1 (ix.key 0)).data 0 4 = POOL ∧
    rd (d1 (ix.key 0)).data 16 8 = 0 ∧ 0 < (d1 (ix.key 0)).lamports := by
  simp [Ok, initPool, evalC, ne, wh, owned, lenGe, magic, hasOne] at ok
  simp [eval, In.rent, In.knd, In.short, In.cool, In.delay, u64, evalC, ne, Impl.lt, BitVec.toNat_inj] at ok
  obtain ⟨hn, hdis, -, -, -, -, -, -, -, -, -, hrent, -, he0, -, -, -, -, -, -, -, -, -, -, hpo, hpd, hpl⟩ := ok
  have hk : ix.key 0 ≠ ix.key 1 := (hdis 0 (by decide) 1 (by decide)).resolve_left (by decide)
  have hb : ∀ k, k ≠ ix.key 0 → base initPool ix db k = db k := fun k h => by simp [base, initPool, upd, h]
  have hb0 : base initPool ix db (ix.key 0) = ⟨ix.prog, (db (ix.key 0)).lamports, ⟨Array.replicate 168 0⟩⟩ := by
    simp [base, initPool, upd]
  have K0 : KeysOk ix 0 initPool.effs := fun e he i' o' w' v hev hne => by
    rcases in_mem e he with ⟨_, h⟩ | ⟨_, h⟩ | ⟨_, _, _, h⟩ <;> rw [hev] at h <;> cases h; exact absurd rfl hne
  have KL : ∀ i, (i = 0 ∨ i = 1) → ∀ e ∈ initPool.effs, ∀ i' v', e = .lam i' v' → i' ≠ i → ix.key i' ≠ ix.key i := by
    intro i hi e he i' v' hev hne
    rcases in_mem e he with ⟨_, h⟩ | ⟨_, h⟩ | ⟨_, _, _, h⟩ <;> rw [hev] at h <;> cases h <;>
      rcases hi with rfl | rfl <;> first | exact absurd rfl hne | exact hk | exact Ne.symm hk
  have hsz0 : (base initPool ix db (ix.key 0)).data.size = 168 := by rw [hb0]; rfl
  subst hd
  refine ⟨hk, by rw [he0]; rfl, fun k h0 => ?_, fun k h0 h1 => ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · refine ⟨?_, by rw [applyE_owner, hb k h0]⟩
    rw [applyE_data _ _ _ _ _ fun e he i o w v hev => by
      rcases in_mem e he with ⟨_, h⟩ | ⟨_, h⟩ | ⟨_, _, _, h⟩ <;> rw [hev] at h <;> cases h; exact Ne.symm h0, hb k h0]
  · rw [applyE_frame _ _ _ _ _ fun e he => by
      rcases in_mem e he with ⟨_, h⟩ | ⟨_, h⟩ | ⟨_, _, _, h⟩ <;> subst h <;> simp only [E.idx] <;>
        first | exact Ne.symm h1 | exact Ne.symm h0, hb k h0]
  · by_cases hs : rd ix.data 10 8 ≤ (db (ix.key 0)).lamports
    · right; rw [lam_hit _ _ 1 _ _ _ (KL 1 (.inr rfl)) rfl]
      simp [eval, evalC, In.short, In.rent, Impl.lt, hs]
    · left; have := hpd.resolve_left (by simp [hs]); rw [this]; rfl
  · rw [applyE_owner, hb0]
  · rw [applyE_size]; exact hsz0
  · rw [rd_hit _ _ 0 0 4 _ _ _ K0 rfl (by rw [hsz0]; decide)]; simp only [eval]; decide
  · rw [rd_miss _ _ 0 16 8 _ _ K0 rfl, hb0]; exact rd_zero _ (fun j => by simp only [bt, Array.getD_eq_getD_getElem?, Array.getElem?_replicate]; split <;> rfl) 8 16
  · rw [lam_hit _ _ 0 _ _ _ (KL 0 (.inl rfl)) rfl]
    by_cases hs : rd ix.data 10 8 ≤ (db (ix.key 0)).lamports
    · simp [eval, evalC, In.short, In.rent, Impl.lt, hs]; omega
    · simp [eval, evalC, In.short, In.rent, Impl.lt, hs]; omega

theorem in_prom {Wd : World} {ix : Ix} {db post : Db} (r : run Wd initPool ix db = .ok post) :
    (∀ k, k ≠ ix.key 0 → (post k).data = (db k).data ∧ (post k).owner = (db k).owner) ∧ (db (ix.key 0)).data.size = 0 ∧
    (Inv ix.prog db → Inv ix.prog post ∧ isPool ix.prog (post (ix.key 0)) ∧ tot (post (ix.key 0)) = 0 ∧
      ∀ r, ¬ isRec ix.prog (ix.key 0) (post r)) := by
  obtain ⟨ok, -, hp⟩ := post_of_run_b r
  have e := hp rfl; subst e
  obtain ⟨hk, h0, F, Lk, Pay, o0, s0, m0, t0, l0⟩ := in_facts ok _ rfl
  refine ⟨F, h0, fun ⟨Ld, hl, hrf⟩ => ?_⟩
  have nr : ∀ r, ¬ isRec ix.prog (ix.key 0) (applyE ix db initPool.effs (base initPool ix db) r) := by
    intro r hr
    by_cases e : r = ix.key 0
    · subst e; have := hr.2.1; omega
    · obtain ⟨a, b, c, d⟩ := hr; simp only [keyAt, (F r e).1] at b c d; rw [(F r e).2] at a
      have := (hrf r _ ⟨a, b, c, d⟩).2.1; omega
  have pb : ∀ q, q ≠ ix.key 0 → isPool ix.prog (applyE ix db initPool.effs (base initPool ix db) q) → isPool ix.prog (db q) :=
    fun q e ⟨a, b, c⟩ => by rw [(F q e).1] at b c; rw [(F q e).2] at a; exact ⟨a, b, c⟩
  have pf : ∀ q, isPool ix.prog (db q) → isPool ix.prog (applyE ix db initPool.effs (base initPool ix db) q) := fun q hq => by
    have e : q ≠ ix.key 0 := fun e => by subst e; have := hq.2.1; omega
    obtain ⟨a, b, c⟩ := hq; exact ⟨(F q e).2.trans a, by rw [(F q e).1]; exact b, by rw [(F q e).1]; exact c⟩
  have P0 : isPool ix.prog (applyE ix db initPool.effs (base initPool ix db) (ix.key 0)) := by refine ⟨o0, by omega, ?_⟩; exact m0
  refine ⟨⟨?_, fun q hq => ?_, fun r q hr => ?_⟩, P0, t0, nr⟩
  · intro q hq rs nd hrs
    by_cases e : q = ix.key 0
    · subst e; cases rs with
      | nil => simp
      | cons r _ => exact absurd (hrs r List.mem_cons_self) (nr r)
    · have hrs' : ∀ r ∈ rs, isRec ix.prog q (db r) := fun r hr => by
        have := hrs r hr
        have er : r ≠ ix.key 0 := fun er => by subst er; have := this.2.1; omega
        obtain ⟨a, b, c, d⟩ := this; simp only [keyAt, (F r er).1] at b c d; rw [(F r er).2] at a; exact ⟨a, b, c, d⟩
      have := Ld q (pb q e hq) rs nd hrs'
      have es : (rs.map fun r => sh (applyE ix db initPool.effs (base initPool ix db) r)).sum = (rs.map fun r => sh (db r)).sum :=
        sum_congr _ _ fun r hr => by
          have er : r ≠ ix.key 0 := fun er => by subst er; have := (hrs _ hr).2.1; omega
          simp only [sh, (F r er).1]
      simp only [tot, (F q e).1]; simp only [tot] at this; omega
  · by_cases e : q = ix.key 0
    · subst e; exact l0
    · have lp := hl q (pb q e hq)
      by_cases e1 : q = ix.key 1
      · subst e1; rcases Pay with hz | heq
        · have := (pb _ e hq).2.1; omega
        · rw [heq]; exact lp
      · rw [Lk q e e1]; exact lp
  · have er : r ≠ ix.key 0 := fun er => by subst er; have := hr.2.1; omega
    obtain ⟨a, b, c, d⟩ := hr; simp only [keyAt, (F r er).1] at b c d; rw [(F r er).2] at a
    exact pf q (hrf r q ⟨a, b, c, d⟩)

end Proofs
