import Proofs.Cap
/-! DepositCollateral and OracleUpdate. -/
namespace Proofs
open Svm Impl Audit

theorem dep_idx : ∀ e ∈ deposit.effs, e.idx = 0 ∨ e.idx = 1 := by simp [deposit, E.idx]
theorem dep_idxS : ∀ e ∈ deposit.effs, e.idx ∈ [0, 1] := by simp [deposit, E.idx]

theorem dep_prom {W : World} {ix : Ix} {db post : Db} (r : run W deposit ix db = .ok post) :
    u64At (post (ix.key 0)) 88 + u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104
      = u64At (db (ix.key 0)) 88 + u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 ∧
    (∀ k, isPflA ix.prog (db k) → (post k).data ≠ (db k).data → ix.signs (keyAt (db k) 56)) ∧
    (Books ix.prog db → Books ix.prog post) ∧ CapBoth ix.prog db post := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db deposit.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ deposit.checks) => ok (c, e) m
  have nd := g (c := .nodup 6) (e := E_ALIAS) (by simp [deposit])
  have k01 := nodup_ne nd (i := 0) (j := 1) (by decide) (by decide) (by decide)
  have hsz := g (c := .nAccsGe 6) (e := E_KEYS) (by simp [deposit])
  have hs := g (c := .signer 2) (e := E_SIG) (by simp [deposit])
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [deposit])
  have hpf := g (c := isPfl 1) (e := E_MAGIC) (by simp [deposit])
  have how := g (c := hasOne 1 56 2) (e := E_OWNERMM) (by simp [deposit])
  have c2 := g (c := C.noCarry (u64 0 96) Dep.amt) (e := E_OVERFLOW) (by simp [deposit])
  have c3 := g (c := C.noCarry (u64 0 88) Dep.amt) (e := E_OVERFLOW) (by simp [deposit])
  simp only [evalC, decide_eq_true_eq] at c2 c3
  simp only [isDex, isPfl, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hpf
  have K0 := keysOk01 ix deposit.effs dep_idx k01 0 (.inl rfl)
  have K1 := keysOk01 ix deposit.effs dep_idx k01 1 (.inr rfl)
  have A0 := acct_post hd.symm P hdx.1
  have A1 := acct_post hd.symm P hpf.1
  have d96 : u64At (post (ix.key 0)) 96 = u64At (db (ix.key 0)) 96 + rd ix.data 1 8 := by
    simp only [u64At, A0.2]; rw [← hd, rd_hit _ _ 0 96 8 _ _ _ K0 rfl (by have := hdx.2.1; omega), ev_add c2]; exact mod_small c2
  have d88 : u64At (post (ix.key 0)) 88 = u64At (db (ix.key 0)) 88 + rd ix.data 1 8 := by
    simp only [u64At, A0.2]; rw [← hd, rd_hit _ _ 0 88 8 _ _ _ K0 rfl (by have := hdx.2.1; omega), ev_add c3]; exact mod_small c3
  have d104 : u64At (post (ix.key 0)) 104 = u64At (db (ix.key 0)) 104 := by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_miss _ _ 0 104 8 _ _ K0 (by simp [deposit, lk, lk1])
  have c1 := g (c := C.noCarry (u64 1 88) Dep.amt) (e := E_OVERFLOW) (by simp [deposit])
  simp only [evalC, decide_eq_true_eq] at c1
  have hdk := g (c := hasOne 1 24 0) (e := E_DEXMM) (by simp [deposit])
  have p88 : capOf (post (ix.key 1)) = capOf (db (ix.key 1)) + rd ix.data 1 8 := by
    simp only [capOf, u64At, A1.2]; rw [← hd, rd_hit _ _ 1 88 8 _ _ _ K1 rfl (by have := hpf.2.1; omega), ev_add c1]; exact mod_small c1
  have m1 : rd (post (ix.key 1)).data 0 4 = rd (db (ix.key 1)).data 0 4 := by
    simp only [A1.2]; rw [← hd]; exact rd_miss _ _ 1 0 4 _ _ K1 (by simp [deposit, lk, lk1])
  refine ⟨by rw [d96, d88, d104]; omega, ?_, fun B => ?_, ?_⟩
  rotate_left 2
  · refine capB_of (TI := [1]) hd.symm P dep_idxS (low_ok (by decide)).1 (low_ok (by decide)).2 (by simp)
      (fun i hi => ?_) (fun i hi hn => ?_) (fun i hi h0 h => ?_) (fun _ => ?_)
    · simp only [List.mem_singleton] at hi; subst hi
      exact ⟨⟨hpf.1, hpf.2.1, hpf.2.2⟩, keyAt_eq (by simpa only [hasOne, evalC, eval, beq_iff_eq] using hdk)⟩
    · simp only [List.mem_cons, List.not_mem_nil, or_false, List.mem_singleton] at hi hn
      rcases hi with rfl | rfl
      · intro h; have := h.2.2; rw [hdx.2.2] at this; simp [DEX, PFL] at this
      · exact absurd rfl hn
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl
      · exact h0 rfl
      · have := h.2.2; rw [m1, hpf.2.2] at this; simp [DEX, PFL] at this
    · simp only [List.map_cons, List.map_nil, List.sum_cons, List.sum_nil, p88, d96]; omega
  · intro k hk hne
    obtain ⟨i, hi, rfl⟩ := changed_in hd.symm P dep_idxS hk.1 hne
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
    rcases hi with rfl | rfl
    · have := hk.2.2; rw [hdx.2.2] at this; simp [DEX, PFL] at this
    · have how' : rd (db (ix.key 1)).data 56 32 = (ix.key 2).toNat := by simpa only [hasOne, evalC, eval, beq_iff_eq] using how
      have hz : 6 ≤ ix.keys.size := by simpa only [evalC, decide_eq_true_eq] using hsz
      rw [keyAt_eq how']; exact signs_of hs (by omega)
  · refine books_of hd.symm P dep_idxS B (fun _ => ?_) fun i hi h0 => ?_
    · have := B _ ⟨hdx.1, hdx.2.1, hdx.2.2⟩; rw [d96, d88, d104]; omega
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl
      · exact absurd rfl h0
      · rw [A1.2, ← hd, rd_miss _ _ 1 0 4 _ _ K1 (by simp [deposit, lk, lk1]), hpf.2.2]; simp [DEX, PFL]

theorem orc_idx : ∀ e ∈ oracle.effs, e.idx = 0 := by simp [oracle, E.idx]
theorem orc_idxS : ∀ e ∈ oracle.effs, e.idx ∈ [0] := by simp [oracle, E.idx]

theorem orc_prom {W : World} {ix : Ix} {db post : Db} (r : run W oracle ix db = .ok post) :
    (let m := db (ix.key 0); let px := u64At (post (ix.key 0)) 80
      ix.signs (keyAt m 48) ∧ (markOf m ≠ 0 → px * BPS ≤ markOf m * (BPS + u64At m 160) ∧ markOf m * (BPS - u64At m 160) ≤ px * BPS)) ∧
    (∀ k, isPflA ix.prog (db k) → (post k).data = (db k).data) ∧
    (Books ix.prog db → Books ix.prog post) ∧ CapBoth ix.prog db post := by
  obtain ⟨ok, P, hc⟩ := post_of_run r
  have pe := hc rfl
  generalize hd : applyE ix db oracle.effs db = d1 at P pe
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ oracle.checks) => ok (c, e) m
  have hsz := g (c := .nAccsGe 2) (e := E_KEYS) (by simp [oracle])
  have hs := g (c := .signer 1) (e := E_SIG) (by simp [oracle])
  have hmk := g (c := isMkt 0) (e := E_MAGIC) (by simp [oracle])
  have hau := g (c := hasOne 0 48 1) (e := E_AUTH) (by simp [oracle])
  have hmm := g (c := .le Orc.mm (.lit BPS)) (e := E_PARAMS) (by simp [oracle])
  have f1 := g (c := mulF Orc.px (.lit BPS)) (e := E_OVERFLOW) (by simp [oracle])
  have f2 := g (c := mulF (mark 0) (.add (.lit BPS) Orc.mm)) (e := E_OVERFLOW) (by simp [oracle])
  have b1 := g (c := wh (ne (mark 0) (.lit 0)) (.le (mul Orc.px (.lit BPS)) (mul (mark 0) (.add (.lit BPS) Orc.mm)))) (e := E_CLAMP) (by simp [oracle])
  have b2 := g (c := wh (ne (mark 0) (.lit 0)) (.le (mul (mark 0) (.sub (.lit BPS) Orc.mm)) (mul Orc.px (.lit BPS)))) (e := E_CLAMP) (by simp [oracle])
  simp only [isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hmk
  have A0 := acct_post hd.symm P hmk.1
  have K0 : KeysOk ix 0 oracle.effs := fun e he i' o' w' v hev hne => by have := orc_idx e he; subst hev; simp [E.idx] at this; omega
  have p80 : u64At (post (ix.key 0)) 80 = rd ix.data 1 8 := by
    simp only [u64At, A0.2]; rw [← hd, rd_hit _ _ 0 80 8 _ _ _ K0 rfl (by have := hmk.2.1; omega)]; exact mod_small (rd8 _ _)
  -- the clamp, read: u64 products, the lower one bounded by the upper (the non-linear step: monotone product)
  simp only [evalC, decide_eq_true_eq, wh, ne, Bool.or_eq_true, Bool.not_eq_true', beq_iff_eq, mul, mulF] at hmm f1 f2 b1 b2
  have em : eval ix db Orc.mm ≤ BPS := hmm
  rw [p80]
  have m00 : rd (post (ix.key 0)).data 0 4 = rd (db (ix.key 0)).data 0 4 := by
    rw [A0.2, ← hd]; exact rd_miss _ _ 0 0 4 _ _ K0 (by simp [oracle, lk, lk1])
  have nd0 : ¬ isDexA ix.prog (post (ix.key 0)) := fun hD => by have := hD.2.2; rw [m00, hmk.2.2] at this; simp [DEX, MARKET] at this
  refine ⟨⟨?_, fun hnz => ?_⟩, ?_, ?_, ?_⟩
  rotate_left 4
  · refine capB_of (TI := []) hd.symm P orc_idxS (low_ok (by decide)).1 (low_ok (by decide)).2 (by simp) (fun i hi => by simp at hi)
      (fun i hi _ h => ?_) (fun i hi h0 => by simp at hi; subst hi; exact absurd rfl h0) (fun hD => absurd hD nd0)
    simp at hi; subst hi; have := h.2.2; rw [hmk.2.2] at this; simp [MARKET, PFL] at this
  · have hau' : rd (db (ix.key 0)).data 48 32 = (ix.key 1).toNat := by simpa only [hasOne, evalC, eval, beq_iff_eq] using hau
    have hz : 2 ≤ ix.keys.size := by simpa only [evalC, decide_eq_true_eq] using hsz
    rw [keyAt_eq hau']; exact signs_of hs (by omega)
  · have nz : ¬ (eval ix db (mark 0) = eval ix db (.lit 0)) := hnz
    have c1 := b1.resolve_left (fun h => nz (by simpa using h))
    have c2 := b2.resolve_left (fun h => nz (by simpa using h))
    have em' : rd (db (ix.key 0)).data 160 8 ≤ 10000 := em
    have l1 : eval ix db (V.lit 1) = 1 := rfl
    have sb : eval ix db (.sub (.lit BPS) Orc.mm) = BPS - eval ix db Orc.mm := ev_sub em (by simp [eval, BPS, W64])
    have ab : eval ix db (.add (.lit BPS) Orc.mm) = BPS + eval ix db Orc.mm :=
      ev_add (by simp only [eval, Orc.mm, u64, BPS, W64]; omega)
    simp only [mulDiv, l1, Nat.div_one] at f1 f2
    rw [ab] at f2
    -- the one non-linear step: the lower clamp product is below the upper one, so it fits too
    have mono : eval ix db (mark 0) * (BPS - eval ix db Orc.mm) ≤ eval ix db (mark 0) * (BPS + eval ix db Orc.mm) :=
      Nat.mul_le_mul_left _ (by omega)
    rw [ev_md (by simp only [mulDiv, l1, Nat.div_one]; exact f1), ev_md (by simp only [mulDiv, l1, Nat.div_one, ab]; exact f2), ab] at c1
    rw [ev_md (by simp only [mulDiv, l1, Nat.div_one, sb]; omega), ev_md (by simp only [mulDiv, l1, Nat.div_one]; exact f1), sb] at c2
    simp only [eval, Nat.div_one] at c1 c2
    exact ⟨c1, c2⟩
  · intro k hk; rw [pe]
    by_cases e0 : k = ix.key 0
    · subst e0; have := hk.2.2; rw [hmk.2.2] at this; simp [MARKET, PFL] at this
    · rw [← pe]; exact (untouched hd.symm P orc_idxS hk.1 fun i hi e => by simp at hi; subst hi; exact e0 e.symm).2
  · intro B; refine books_of hd.symm P orc_idxS B (fun hD => ?_) fun i hi h0 => by simp at hi; subst hi; exact absurd rfl h0
    have := hD.2.2; rw [A0.2, ← hd, rd_miss _ _ 0 0 4 _ _ K0 (by simp [oracle, lk, lk1]), hmk.2.2] at this; simp [DEX, MARKET] at this

end Proofs
