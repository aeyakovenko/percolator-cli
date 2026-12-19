import Proofs.Run
/-! Liquidate: only below maintenance at a fresh mark, the leg closes, the books move exactly (capital <-> insurance). -/
namespace Proofs
open Svm Impl Audit

theorem lq_idx : ∀ e ∈ liquidate.effs, e.idx ∈ [0, 1, 2] := by simp [liquidate, E.idx]

theorem lq_prom {W : World} {ix : Ix} {db post : Db} (r : run W liquidate ix db = .ok post) :
    (let m := db (ix.key 1); let f := db (ix.key 2)
      FreshAt m ix.slot ∧ markOf m ≠ 0 ∧ act f ∧ ¬ Covers f m 136 (markOf m) ∧ ¬ act (post (ix.key 2))) ∧
    u64At (post (ix.key 0)) 88 + u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104
      = u64At (db (ix.key 0)) 88 + u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 ∧
    (∀ k, isPflA ix.prog (db k) → (post k).data ≠ (db k).data → ¬ Covers (db k) (db (ix.key 1)) 136 (markOf (db (ix.key 1)))) ∧
    (Books ix.prog db → Books ix.prog post) := by
  obtain ⟨ok, P, hc⟩ := post_of_run r
  have pe := hc rfl
  generalize hd : applyE ix db liquidate.effs db = d1 at P pe
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ liquidate.checks) => ok (c, e) m
  have nd := g (c := .nodup 4) (e := E_ALIAS) (by simp [liquidate])
  have hk : ∀ i ∈ [0, 1, 2], ∀ j ∈ [0, 1, 2], i ≠ j → ix.key i ≠ ix.key j := by
    intro i hi j hj hij; simp only [List.mem_cons, List.not_mem_nil, or_false] at hi hj
    exact nodup_ne nd (by omega) (by omega) hij
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [liquidate])
  have hmk := g (c := isMkt 1) (e := E_MAGIC) (by simp [liquidate])
  have hpf := g (c := isPfl 2) (e := E_MAGIC) (by simp [liquidate])
  have hac := g (c := active 2) (e := E_SIDE) (by simp [liquidate])
  have hmz := g (c := ne Lq.px (.lit 0)) (e := E_STALE) (by simp [liquidate])
  have hmz' : markOf (db (ix.key 1)) ≠ 0 := by simpa [ne, evalC, eval, Lq.px, mark, u64, markOf, u64At] using hmz
  have fr := fresh_of (g (c := C.noCarry (u64 1 88) (u64 1 112)) (e := E_OVERFLOW) (by simp [liquidate, fresh]))
    (g (c := .le .slot (.add (u64 1 88) (u64 1 112))) (e := E_STALE) (by simp [liquidate, fresh]))
  have hfits : ∀ c ∈ fits 2 1 136 (mark 1) Lq.cap, evalC ix db c = true := fun c hc =>
    g (e := E_OVERFLOW) (by
      unfold liquidate; exact List.mem_append_left _ (List.mem_append_right _ (List.mem_map_of_mem (f := fun x => (x, E_OVERFLOW)) hc)))
  have hnc := g (c := .not (covers 2 1 136 Lq.px Lq.cap)) (e := E_HEALTHY) (by simp [liquidate])
  simp only [Lq.px] at hnc
  have hg1 := g (c := wh Lq.gains (.le Lq.dIns (u64 0 104))) (e := E_FUNDS) (by simp [liquidate])
  have hg2 := g (c := wh Lq.gains (C.noCarry (u64 0 96) Lq.dIns)) (e := E_OVERFLOW) (by simp [liquidate])
  have hg3 := g (c := wh (.not Lq.gains) (C.noCarry (u64 0 104) Lq.dIns)) (e := E_OVERFLOW) (by simp [liquidate])
  have hg4 := g (c := wh (.not Lq.gains) (.le Lq.dIns (u64 0 96))) (e := E_OVERFLOW) (by simp [liquidate])
  simp only [isDex, isPfl, isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hpf hmk
  have L := legRead (px := mark 1) (ev_u64 ix db 1 80) hfits
  have ncv : ¬ Covers (db (ix.key 2)) (db (ix.key 1)) 136 (markOf (db (ix.key 1))) := fun h =>
    by simp only [evalC, Bool.not_eq_true'] at hnc; rw [(covers_iff L hfits).2 h] at hnc; cases hnc
  have K := keysOkS ix liquidate.effs [0, 1, 2] lq_idx hk
  have A2 := acct_post hd.symm P hpf.1
  have A0 := acct_post hd.symm P hdx.1
  have nact : ¬ act (post (ix.key 2)) := by
    simp only [act, A2.2]; rw [← hd, rd_hit _ _ 2 144 1 _ _ _ (K 2 (by simp)) rfl (by have := hpf.2.1; omega)]; simp [eval]
  -- the Dex: capital and insurance trade dIns, the vault balance stays
  have d88 : u64At (post (ix.key 0)) 88 = u64At (db (ix.key 0)) 88 := by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_miss _ _ 0 88 8 _ _ (K 0 (by simp)) (by simp [liquidate, lk, lk1])
  have s0 : 112 ≤ (db (ix.key 0)).data.size := by have := hdx.2.1; omega
  have d96 : u64At (post (ix.key 0)) 96 = eval ix db (.ite Lq.gains (V.add (u64 0 96) Lq.dIns) (V.sub (u64 0 96) Lq.dIns)) % 256 ^ 8 := by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_hit _ _ 0 96 8 _ _ _ (K 0 (by simp)) rfl (by omega)
  have d104 : u64At (post (ix.key 0)) 104 = eval ix db (.ite Lq.gains (V.sub (u64 0 104) Lq.dIns) (V.add (u64 0 104) Lq.dIns)) % 256 ^ 8 := by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_hit _ _ 0 104 8 _ _ _ (K 0 (by simp)) rfl (by omega)
  have b96 := ev_u64 ix db 0 96; have b104 := ev_u64 ix db 0 104
  have sum : u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 = u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104 := by
    rw [d96, d104]; conv => lhs; unfold eval
    cases hgn : evalC ix db Lq.gains
    · have h3 : eval ix db (u64 0 104) + eval ix db Lq.dIns < W64 := by simpa [wh, evalC, hgn] using hg3
      have h4 : eval ix db Lq.dIns ≤ eval ix db (u64 0 96) := by simpa [wh, evalC, hgn] using hg4
      simp only [hgn, Bool.false_eq_true, ite_false]
      rw [ev_add h3, ev_sub h4 b96, mod_small (by omega), mod_small (by omega)]; simp only [eval, u64, u64At] at *; omega
    · have h1 : eval ix db Lq.dIns ≤ eval ix db (u64 0 104) := by simpa [wh, evalC, hgn] using hg1
      have h2 : eval ix db (u64 0 96) + eval ix db Lq.dIns < W64 := by simpa [wh, evalC, hgn] using hg2
      simp only [hgn, ite_true]
      rw [ev_add h2, ev_sub h1 b104, mod_small (by omega), mod_small (by omega)]; simp only [eval, u64, u64At] at *; omega
  refine ⟨⟨fr, hmz', by simpa only [act, active, evalC, eval, beq_iff_eq] using hac, ncv, nact⟩, by rw [d88]; omega, ?_, fun B => ?_⟩
  · intro k hk' hne
    obtain ⟨i, hi, rfl⟩ := changed_in hd.symm P lq_idx hk'.1 hne
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
    rcases hi with rfl | rfl | rfl
    · have := hk'.2.2; rw [hdx.2.2] at this; simp [DEX, PFL] at this
    · have := hk'.2.2; rw [hmk.2.2] at this; simp [MARKET, PFL] at this
    · exact ncv
  · refine books_of hd.symm P lq_idx B (fun _ => ?_) fun i hi h0 => ?_
    · have := B _ ⟨hdx.1, hdx.2.1, hdx.2.2⟩; rw [d88]; omega
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl | rfl
      · exact absurd rfl h0
      · rw [pe, ← hd, rd_miss _ _ 1 0 4 _ _ (K 1 (by simp)) (by simp [liquidate, lk, lk1]), hmk.2.2]; simp [DEX, MARKET]
      · rw [pe, ← hd, rd_miss _ _ 2 0 4 _ _ (K 2 (by simp)) (by simp [liquidate, lk, lk1]), hpf.2.2]; simp [DEX, PFL]

end Proofs
