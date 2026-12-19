import Proofs.Dep
/-! Request, cancel (they write only the receipt's queue fields), close. -/
namespace Proofs
open Svm Impl Audit

attribute [local irreducible] Svm.rd Svm.mulDiv

/-- a CPI-free handler writing only account `i` at offsets >= 88 -/
theorem queue_prom {Wd : World} {h : H} {ix : Ix} {db post : Db} (r : run Wd h ix db = .ok post) (hc : h.cpi = none)
    (hcr : h.create = none)
    (i : Nat) (hq : ∀ e ∈ h.effs, ∃ o w v, e = .put i o w v ∧ 88 ≤ o) :
    Ok ix db h.checks ∧ (Ledger ix.prog db → Ledger ix.prog post) ∧ (∀ k, k ≠ ix.key i → post k = db k) ∧
    (∀ k, sh (post k) = sh (db k)) ∧ (∀ k, live ix.prog (db k) → live ix.prog (post k)) ∧ (∀ k, tot (post k) = tot (db k)) ∧
    (Inv ix.prog db → Inv ix.prog post) := by
  obtain ⟨ok, -, hp⟩ := post_of_run r hcr
  have e := hp hc; subst e
  have L := fun k o w (hw : o + w ≤ 88) => rd_low ix db i 88 h.effs db hq k o w hw
  refine ⟨ok, ledger_mono (fun k q ⟨a, b, c, d⟩ => ?_) (fun q ⟨a, b, c⟩ => ?_), fun k hk => applyE_frame _ _ _ _ _ fun e he => by
    obtain ⟨o, w, v, rfl, -⟩ := hq e he; exact Ne.symm hk, fun k => (L k 8 8 (by decide)).1, fun k hl => ?_,
    fun k => (L k 16 8 (by decide)).1, ?_⟩
  · have l0 := L k 0 4 (by decide); have l16 := L k 16 32 (by decide)
    simp only [keyAt, l0.1, l0.2.1, l0.2.2, l16.1] at a b c d
    exact ⟨⟨a, b, c, d⟩, Nat.le_of_eq (L k 8 8 (by decide)).1⟩
  · have l0 := L q 0 4 (by decide)
    rw [l0.1] at c; rw [l0.2.1] at a; rw [l0.2.2] at b
    exact ⟨⟨a, b, c⟩, Nat.le_of_eq (L q 16 8 (by decide)).1.symm⟩
  · have l0 := L k 0 4 (by decide); obtain ⟨a, b, c⟩ := live_iff.1 hl
    exact live_iff.2 ⟨l0.2.1.trans a, l0.2.2.trans b, l0.1.trans c⟩
  · have Lm := fun k => applyE_lam ix db h.effs db k fun e he => by obtain ⟨o, w, v, h, -⟩ := hq e he; exact ⟨_, _, _, _, h⟩
    have PB : ∀ q, isPool ix.prog (applyE ix db h.effs db q) ↔ isPool ix.prog (db q) := fun q => by
      have l0 := L q 0 4 (by decide); simp only [isPool, l0.1, l0.2.1, l0.2.2]
    have RB : ∀ k q, isRec ix.prog q (applyE ix db h.effs db k) ↔ isRec ix.prog q (db k) := fun k q => by
      have l0 := L k 0 4 (by decide); have l16 := L k 16 32 (by decide); simp only [isRec, keyAt, l0.1, l0.2.1, l0.2.2, l16.1]
    intro ⟨Ld, hl, hrf⟩
    refine ⟨?_, fun q hq => by rw [Lm]; exact hl q ((PB q).1 hq), fun k q hk => (PB q).2 (hrf k q ((RB k q).1 hk))⟩
    exact ledger_mono (fun k q hk => ⟨(RB k q).1 hk, Nat.le_of_eq (L k 8 8 (by decide)).1⟩)
      (fun q hq => ⟨(PB q).1 hq, Nat.le_of_eq (L q 16 8 (by decide)).1.symm⟩) Ld

theorem rq_q : ∀ e ∈ request.effs, ∃ o w v, e = .put 1 o w v ∧ 88 ≤ o := by
  intro e he; simp only [request, List.mem_cons, List.not_mem_nil, or_false] at he
  rcases he with h | h | h | h <;> subst h <;> exact ⟨_, _, _, rfl, by decide⟩
theorem cn_q : ∀ e ∈ cancel.effs, ∃ o w v, e = .put 0 o w v ∧ 88 ≤ o := by
  intro e he; simp only [cancel, List.mem_cons, List.not_mem_nil, or_false] at he
  rcases he with h | h | h | h | h <;> subst h <;> exact ⟨_, _, _, rfl, by decide⟩

/-- request: only the receipt changes, and its stored owner signed -/
theorem rq_owner {ix : Ix} {db : Db} (ok : Ok ix db request.checks) : keyAt (db (ix.key 1)) 48 = ix.key 2 ∧ ix.signs (ix.key 2) := by
  simp [Ok, request, evalC, ne, lt, wh, owned, lenGe, magic, hasOne] at ok
  simp [eval, u64, evalC, ne, BitVec.toNat_inj] at ok
  obtain ⟨-, hn, -, -, -, hs, -, -, -, -, -, -, -, hw, -⟩ := ok
  exact ⟨keyAt_eq hw, signs_of (by simpa [Array.getD_eq_getD_getElem?] using hs) (by omega)⟩

theorem cn_owner {ix : Ix} {db : Db} (ok : Ok ix db cancel.checks) : keyAt (db (ix.key 0)) 48 = ix.key 1 ∧ ix.signs (ix.key 1) := by
  simp [Ok, cancel, evalC, ne, owned, magic, hasOne] at ok
  simp [eval, u64, evalC, BitVec.toNat_inj] at ok
  obtain ⟨hn, -, -, hs, -, -, -, hw⟩ := ok
  exact ⟨keyAt_eq hw, signs_of (by simpa [Array.getD_eq_getD_getElem?] using hs) (by omega)⟩

/-! Close. -/
theorem cl_idx : ∀ e ∈ close.effs, e.idx = 0 ∨ e.idx = 1 := by
  intro e he; simp only [close, zero17, List.mem_append, List.mem_map, List.mem_range] at he
  rcases he with ⟨a, _, rfl⟩ | he
  · simp [E.idx]
  · simp only [List.mem_cons, List.not_mem_nil, or_false] at he
    rcases he with h | h | h <;> subst h <;> simp [E.idx]

theorem cl_facts {ix : Ix} {db : Db} (ok : Ok ix db close.checks) :
    ix.key 0 ≠ ix.key 1 ∧ live ix.prog (db (ix.key 0)) ∧ keyAt (db (ix.key 0)) 48 = ix.key 1 ∧ ix.signs (ix.key 1) ∧
    sh (db (ix.key 0)) = 0 ∧ (db (ix.key 1)).lamports + (db (ix.key 0)).lamports < W64 := by
  simp [Ok, close, evalC, ne, owned, magic, hasOne] at ok
  simp [eval, u64, evalC, BitVec.toNat_inj] at ok
  obtain ⟨hn, hd, -, -, hs, ho, hl, hm, hw, hz, hc⟩ := ok
  exact ⟨fun e => (hd 0 (by decide) 1 (by decide)).resolve_left (by decide) e, live_iff.2 ⟨ho, hl, hm⟩, keyAt_eq hw,
    signs_of (by simpa [Array.getD_eq_getD_getElem?] using hs) (by omega), hz, hc⟩

theorem cl_prom {Wd : World} {ix : Ix} {db post : Db} (r : run Wd close ix db = .ok post) :
    (Ledger ix.prog db → Ledger ix.prog post) ∧
    (∀ k, (db k).owner = ix.prog → k ≠ ix.key 0 → k ≠ ix.key 1 → (post k).data = (db k).data) ∧
    (∀ k, live ix.prog (db k) → (post k).data ≠ (db k).data → ix.signs (keyAt (db k) 48)) ∧
    (∀ k, live ix.prog (db k) → ¬ sh (post k) < sh (db k)) ∧
    (∀ k, live ix.prog (db k) → ¬ live ix.prog (post k) → sh (db k) = 0 ∧ k = ix.key 0 ∧ ix.key 1 = keyAt (db k) 48 ∧
      (post (ix.key 1)).lamports = (db (ix.key 1)).lamports + (db k).lamports ∧ (post k).lamports = 0) ∧
    (∀ k, live ix.prog (db k) → sh (post k) ≤ sh (db k)) ∧ (∀ k, isPool ix.prog (db k) → tot (post k) = tot (db k)) ∧
    (Inv ix.prog db → Inv ix.prog post) := by
  obtain ⟨ok, P, hp⟩ := post_of_run r
  have e := hp rfl; subst e
  obtain ⟨hk, hl0, hw, hs, hz, hc⟩ := cl_facts ok
  have D1 : ∀ k, k ≠ ix.key 0 → (applyE ix db close.effs db k).data = (db k).data := fun k h0 =>
    applyE_data _ _ _ _ _ fun e he i o w v hev => by
      have := cl_idx e he; subst hev; simp only [E.idx] at this
      rcases this with rfl | rfl
      · exact Ne.symm h0
      · simp [close, zero17] at he
  have O := fun k (h : k ≠ ix.key 0) => (D1 k h)
  have own := fun k => applyE_owner ix db close.effs db k
  have m0 : rd (applyE ix db close.effs db (ix.key 0)).data 0 4 = CLOSED := by
    rw [rd_hit _ _ 0 0 4 _ _ _ (keysOk01 ix _ cl_idx hk 0 (.inl rfl)) rfl (by have := (live_iff.1 hl0).2.1; omega)]
    simp [eval, CLOSED]
  have nl : ¬ live ix.prog (applyE ix db close.effs db (ix.key 0)) := fun h => by
    have := (live_iff.1 h).2.2; rw [m0] at this; simp [CLOSED, RECPT] at this
  have keepLive : ∀ k, k ≠ ix.key 0 → live ix.prog (db k) → live ix.prog (applyE ix db close.effs db k) := fun k h0 hl => by
    obtain ⟨a, b, c⟩ := live_iff.1 hl; exact live_iff.2 ⟨(own k).trans a, by rw [O k h0]; exact b, by rw [O k h0]; exact c⟩
  have KL : ∀ e ∈ close.effs, ∀ i' v', e = .lam i' v' → i' ≠ 1 → ix.key i' ≠ ix.key 1 := by
    intro e he i' v' hev hne; have := cl_idx e he; subst hev; simp only [E.idx] at this
    rcases this with rfl | rfl
    · exact hk
    · exact absurd rfl hne
  have KL0 : ∀ e ∈ close.effs, ∀ i' v', e = .lam i' v' → i' ≠ 0 → ix.key i' ≠ ix.key 0 := by
    intro e he i' v' hev hne; have := cl_idx e he; subst hev; simp only [E.idx] at this
    rcases this with rfl | rfl
    · exact absurd rfl hne
    · exact Ne.symm hk
  refine ⟨ledger_mono (fun k q hq => ?_) (fun q hq => ?_), fun k _ h0 _ => O k h0, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · by_cases h0 : k = ix.key 0
    · subst h0; exact absurd ⟨hq.1, hq.2.1, hq.2.2.1⟩ (fun h => nl (live_iff.2 h))
    · obtain ⟨a, b, c, d⟩ := hq; simp only [keyAt, O k h0] at b c d; rw [own] at a
      exact ⟨⟨a, b, c, d⟩, by simp only [sh, O k h0]; exact Nat.le_refl _⟩
  · by_cases h0 : q = ix.key 0
    · subst h0; have := hq.2.1; rw [applyE_size] at this; have := (live_iff.1 hl0).2.1; omega
    · obtain ⟨a, b, c⟩ := hq; rw [O q h0] at b c; rw [own] at a
      exact ⟨⟨a, b, c⟩, by simp only [tot, O q h0]; exact Nat.le_refl _⟩
  · intro k hl hne
    by_cases h0 : k = ix.key 0
    · subst h0; rw [hw]; exact hs
    · exact absurd (O k h0) hne
  · intro k hl hlt
    by_cases h0 : k = ix.key 0
    · subst h0; omega
    · simp only [sh, O k h0] at hlt; omega
  · intro k hl hn
    by_cases h0 : k = ix.key 0
    · subst h0
      refine ⟨hz, rfl, hw.symm, ?_, lam_hit _ _ 0 _ _ _ KL0 rfl⟩
      rw [lam_hit _ _ 1 _ _ _ KL rfl]; simp only [eval]; exact Nat.mod_eq_of_lt hc
    · exact absurd (keepLive k h0 hl) hn
  · intro k hl
    by_cases h0 : k = ix.key 0
    · subst h0; simp only [sh]
      rw [rd_hit _ _ 0 8 8 _ _ _ (keysOk01 ix _ cl_idx hk 0 (.inl rfl)) rfl (by have := (live_iff.1 hl0).2.1; omega)]
      simp [eval, evalC]
    · simp only [sh, O k h0]; exact Nat.le_refl _
  · intro k hp
    have h0 : k ≠ ix.key 0 := fun e => by subst e; have := hp.2.1; have := (live_iff.1 hl0).2.1; omega
    simp only [tot, O k h0]
  · intro ⟨Ld, hl, hrf⟩
    have np : ∀ q, isPool ix.prog (applyE ix db close.effs db q) → q ≠ ix.key 0 := fun q hq e => by
      subst e; have := hq.2.1; rw [applyE_size] at this; have := (live_iff.1 hl0).2.1; omega
    have PB : ∀ q, isPool ix.prog (applyE ix db close.effs db q) → isPool ix.prog (db q) := fun q hq => by
      obtain ⟨a, b, c⟩ := hq; have h0 := np q ⟨a, b, c⟩; rw [O q h0] at b c; rw [own] at a; exact ⟨a, b, c⟩
    have PF : ∀ q, isPool ix.prog (db q) → isPool ix.prog (applyE ix db close.effs db q) := fun q hq => by
      have h0 : q ≠ ix.key 0 := fun e => by subst e; have := hq.2.1; have := (live_iff.1 hl0).2.1; omega
      obtain ⟨a, b, c⟩ := hq; exact ⟨(own q).trans a, by rw [O q h0]; exact b, by rw [O q h0]; exact c⟩
    refine ⟨?_, fun q hq => ?_, fun k q hk => ?_⟩
    · refine ledger_mono (fun k q hq => ?_) (fun q hq => ⟨PB q hq, by simp only [tot, O q (np q hq)]; exact Nat.le_refl _⟩) Ld
      by_cases h0 : k = ix.key 0
      · subst h0; exact absurd ⟨hq.1, hq.2.1, hq.2.2.1⟩ (fun h => nl (live_iff.2 h))
      · obtain ⟨a, b, c, d⟩ := hq; simp only [keyAt, O k h0] at b c d; rw [own] at a
        exact ⟨⟨a, b, c, d⟩, by simp only [sh, O k h0]; exact Nat.le_refl _⟩
    · have h0 := np q hq; have lp := hl q (PB q hq)
      by_cases h1 : q = ix.key 1
      · subst h1; rw [lam_hit _ _ 1 _ _ _ KL rfl]; simp only [eval]; rw [Nat.mod_eq_of_lt hc]; omega
      · rw [applyE_frame _ _ _ _ _ fun e he => by rcases cl_idx e he with x | x <;> rw [x]; exact Ne.symm h0; exact Ne.symm h1]
        exact lp
    · by_cases h0 : k = ix.key 0
      · subst h0; exact absurd ⟨hk.1, hk.2.1, hk.2.2.1⟩ (fun h => nl (live_iff.2 h))
      · obtain ⟨a, b, c, d⟩ := hk; simp only [keyAt, O k h0] at b c d; rw [own] at a
        exact PF q (hrf k q ⟨a, b, c, d⟩)

end Proofs
