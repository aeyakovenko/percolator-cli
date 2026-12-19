import Proofs.All
/-! (s) System solvency over the `core` handlers (refresh: rf_books, by lean-vc). -/
namespace Proofs
open Svm Impl Audit

/-- a handler whose own Dex (index 0) moves vault and capital + insurance in step, leaves residual and buffer, and whose
other written accounts are no Dexes, keeps system solvency -/
theorem solv_of {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} {S : List Nat} (hd : d1 = applyE ix db es db)
    (P : Post p d1 post) (hS : ∀ e ∈ es, e.idx ∈ S) (h80 : ∀ e ∈ es, ∀ i o w v, e = .put i o w v → 80 ≤ o)
    (hl : ∀ e ∈ es, ∀ i v, e ≠ .lam i v) (B : SystemSolvent p db)
    (h0 : isDexA p (db (ix.key 0)) → u64At (post (ix.key 0)) 88 + u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104
      = u64At (db (ix.key 0)) 88 + u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 ∧
      u64At (post (ix.key 0)) 112 = u64At (db (ix.key 0)) 112 ∧ u64At (post (ix.key 0)) 128 = u64At (db (ix.key 0)) 128)
    (hmag : ∀ i ∈ S, ix.key i ≠ ix.key 0 → ¬ isDexA p (db (ix.key i))) : SystemSolvent p post := by
  intro d hD
  have hD0 := (shape_kept hd P h80 hl).1 d hD
  by_cases e : d = ix.key 0
  · subst e; have := B _ hD0; have := h0 hD0; omega
  · by_cases h : ∃ i ∈ S, ix.key i = d
    · obtain ⟨i, hi, rfl⟩ := h; exact absurd hD0 (hmag i hi e)
    · have u := (untouched hd P hS hD0.1 fun i hi e => h ⟨i, hi, e⟩).2
      have := B d hD0; simp only [u64At, u] at this ⊢; exact this

theorem not_dex {p : Key} {a : Acct} {m : Nat} (hm : rd a.data 0 4 = m) (hne : m ≠ DEX) : ¬ isDexA p a :=
  fun h => hne (hm.symm.trans h.2.2)

theorem miss_at {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db) (P : Post p d1 post) {i o : Nat}
    (ho : (db (ix.key i)).owner = p) (K : KeysOk ix i es) (hm : isMiss (lk i o 8 es) = true) :
    u64At (post (ix.key i)) o = u64At (db (ix.key i)) o := by
  simp only [u64At]; rw [(acct_post hd P ho).2, hd]
  exact rd_miss _ _ i o 8 _ _ K (by revert hm; cases lk i o 8 es <;> simp [isMiss])

theorem dep_solv {W : World} {ix : Ix} {db post : Db} (r : run W deposit ix db = .ok post) (B : SystemSolvent ix.prog db) :
    SystemSolvent ix.prog post := by
  have ex := (dep_prom r).1
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db deposit.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ deposit.checks) => ok (c, e) m
  have k01 := nodup_ne (g (c := .nodup 6) (e := E_ALIAS) (by simp [deposit])) (i := 0) (j := 1) (by decide) (by decide) (by decide)
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [deposit])
  have hpf := g (c := isPfl 1) (e := E_MAGIC) (by simp [deposit])
  simp only [isDex, isPfl, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hpf
  have K0 := keysOk01 ix _ dep_idx k01 0 (.inl rfl)
  refine solv_of hd.symm P dep_idxS (low_ok (by decide)).1 (low_ok (by decide)).2 B
    (fun _ => ⟨ex, miss_at hd.symm P hdx.1 K0 (by decide), miss_at hd.symm P hdx.1 K0 (by decide)⟩) fun i hi h0 => ?_
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
  rcases hi with rfl | rfl
  · exact absurd rfl h0
  · exact not_dex hpf.2.2 (by decide)

theorem w7_solv {W : World} {ix : Ix} {db post : Db} (r : run W withdraw7 ix db = .ok post) (B : SystemSolvent ix.prog db) :
    SystemSolvent ix.prog post := by
  have ex := (w7_prom r).1
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db withdraw7.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ withdraw7.checks) => ok (c, e) m
  have k01 := nodup_ne (g (c := .nodup 7) (e := E_ALIAS) (by simp [withdraw7])) (i := 0) (j := 1) (by decide) (by decide) (by decide)
  have ho0 := g (c := owned 0) (e := E_OWNER) (by simp [withdraw7])
  have hm1 := g (c := magic 1 PFL) (e := E_MAGIC) (by simp [withdraw7])
  simp only [owned, magic, evalC, eval, beq_iff_eq, BitVec.toNat_inj] at ho0 hm1
  have K0 := keysOk01 ix _ w7_idx k01 0 (.inl rfl)
  refine solv_of hd.symm P w7_idxS (low_ok (by rw [w7_effs]; decide)).1 (low_ok (by rw [w7_effs]; decide)).2 B
    (fun _ => ⟨ex, miss_at hd.symm P ho0 K0 (by rw [w7_effs]; decide), miss_at hd.symm P ho0 K0 (by rw [w7_effs]; decide)⟩) fun i hi h0 => ?_
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
  rcases hi with rfl | rfl
  · exact absurd rfl h0
  · exact not_dex hm1 (by decide)

theorem orc_solv {W : World} {ix : Ix} {db post : Db} (r : run W oracle ix db = .ok post) (B : SystemSolvent ix.prog db) :
    SystemSolvent ix.prog post := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db oracle.effs db = d1 at P
  have hmk := ok (isMkt 0, E_MAGIC) (by simp [oracle])
  simp only [isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hmk
  refine solv_of hd.symm P orc_idxS (low_ok (by decide)).1 (low_ok (by decide)).2 B
    (fun h => absurd h (not_dex hmk.2.2 (by decide))) fun i hi h0 => by simp at hi; subst hi; exact absurd rfl h0

theorem lq_solv {W : World} {ix : Ix} {db post : Db} (r : run W liquidate ix db = .ok post) (B : SystemSolvent ix.prog db) :
    SystemSolvent ix.prog post := by
  have ex := (lq_prom r).2.1
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db liquidate.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ liquidate.checks) => ok (c, e) m
  have nd := g (c := .nodup 4) (e := E_ALIAS) (by simp [liquidate])
  have hk : ∀ i ∈ [0, 1, 2], ∀ j ∈ [0, 1, 2], i ≠ j → ix.key i ≠ ix.key j := by
    intro i hi j hj hij; simp only [List.mem_cons, List.not_mem_nil, or_false] at hi hj
    exact nodup_ne nd (by omega) (by omega) hij
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [liquidate])
  have hmk := g (c := isMkt 1) (e := E_MAGIC) (by simp [liquidate])
  have hpf := g (c := isPfl 2) (e := E_MAGIC) (by simp [liquidate])
  simp only [isDex, isPfl, isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hpf hmk
  have K0 := keysOkS ix _ _ lq_idx hk 0 (by simp)
  refine solv_of hd.symm P lq_idx (low_ok (by decide)).1 (low_ok (by decide)).2 B
    (fun _ => ⟨ex, miss_at hd.symm P hdx.1 K0 (by decide), miss_at hd.symm P hdx.1 K0 (by decide)⟩) fun i hi h0 => ?_
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
  rcases hi with rfl | rfl | rfl
  · exact absurd rfl h0
  · exact not_dex hmk.2.2 (by decide)
  · exact not_dex hpf.2.2 (by decide)

theorem tr_solv {W : World} {ix : Ix} {db post : Db} (r : run W trade ix db = .ok post) (B : SystemSolvent ix.prog db) :
    SystemSolvent ix.prog post := by
  have ex := (tr_prom r).2.2.1
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db trade.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ trade.checks) => ok (c, e) m
  have nd := g (c := .nodup 7) (e := E_ALIAS) (by simp [trade])
  have S4 : ∀ i ∈ [0, 1, 2, 4], i < 7 := by simp
  have hk : ∀ i ∈ [0, 1, 2, 4], ∀ j ∈ [0, 1, 2, 4], i ≠ j → ix.key i ≠ ix.key j :=
    fun i hi j hj hij => nodup_ne nd (S4 i hi) (S4 j hj) hij
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [trade])
  have hmk := g (c := isMkt 1) (e := E_MAGIC) (by simp [trade])
  have hpa := g (c := isPfl 2) (e := E_MAGIC) (by simp [trade])
  have hpb := g (c := isPfl 4) (e := E_MAGIC) (by simp [trade])
  simp only [isDex, isPfl, isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hmk hpa hpb
  have K0 := keysOkS ix _ _ tr_idx hk 0 (by simp)
  refine solv_of hd.symm P tr_idx (low_ok (by decide)).1 (low_ok (by decide)).2 B
    (fun _ => ⟨ex, miss_at hd.symm P hdx.1 K0 (by decide), miss_at hd.symm P hdx.1 K0 (by decide)⟩) fun i hi h0 => ?_
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
  rcases hi with rfl | rfl | rfl | rfl
  · exact absurd rfl h0
  · exact not_dex hmk.2.2 (by decide)
  · exact not_dex hpa.2.2 (by decide)
  · exact not_dex hpb.2.2 (by decide)

theorem solv_core {W : World} {ix : Ix} {db post : Db} (r : core W ix db = .ok post) (B : SystemSolvent ix.prog db) :
    SystemSolvent ix.prog post := by
  rcases core_run r with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
  · exact dep_solv h B
  · exact orc_solv h B
  · exact w7_solv h B
  · exact lq_solv h B
  · exact tr_solv h B

theorem solv_other {p q : Key} {db post : Db} (hq : q ≠ p) (h : OwnRule q db post) (B : SystemSolvent p db) : SystemSolvent p post := by
  intro d hD
  by_cases o : (db d).owner = p
  · obtain ⟨-, hdat⟩ := h.keep hq o
    have := B d ⟨o, hdat ▸ hD.2.1, hdat ▸ hD.2.2⟩
    simpa only [u64At, hdat] using this
  · have := hD.2.2; rw [rd_zero (h.newly hD.1 o)] at this; simp [DEX] at this

end Proofs
