import Proofs.Cap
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
    (Books ix.prog db → Books ix.prog post) ∧ CapBoth ix.prog db post := by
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
  -- the capital: the closed leg's capital is cap', the Dex's totalCapital moves by the same difference
  have cl : eval ix db Lq.cap' < W64 := by
    unfold Lq.cap'; simp only [eval]; split
    · exact Nat.mod_lt _ (by decide)
    · simp [W64]
  have capE : capOf (post (ix.key 2)) = eval ix db Lq.cap' := by
    simp only [capOf, u64At, A2.2]; rw [← hd, rd_hit _ _ 2 88 8 _ _ _ (K 2 (by simp)) rfl (by have := hpf.2.1; omega)]; exact mod_small cl
  have b2 : eval ix db Lq.cap < W64 := ev_u64 _ _ _ _
  have tcE : u64At (post (ix.key 0)) 96 + capOf (db (ix.key 2)) = u64At (db (ix.key 0)) 96 + eval ix db Lq.cap' := by
    rw [d96]; conv => lhs; unfold eval
    have cdef : capOf (db (ix.key 2)) = eval ix db Lq.cap := rfl
    rw [cdef]
    cases hgn : evalC ix db Lq.gains
    · have h4 : eval ix db Lq.dIns ≤ eval ix db (u64 0 96) := by simpa [wh, evalC, hgn] using hg4
      have lt' : ¬ eval ix db Lq.cap ≤ eval ix db Lq.cap' := by simpa [Lq.gains, evalC] using hgn
      have dI : eval ix db Lq.dIns = eval ix db Lq.cap - eval ix db Lq.cap' := by
        unfold Lq.dIns; conv => lhs; unfold eval
        rw [hgn]; simp only [Bool.false_eq_true, ite_false]; exact ev_sub (by omega) b2
      simp only [hgn, Bool.false_eq_true, ite_false]
      rw [ev_sub h4 b96, mod_small (by omega)]; simp only [eval, u64, u64At] at *; omega
    · have h2 : eval ix db (u64 0 96) + eval ix db Lq.dIns < W64 := by simpa [wh, evalC, hgn] using hg2
      have le' : eval ix db Lq.cap ≤ eval ix db Lq.cap' := by simpa [Lq.gains, evalC] using hgn
      have dI : eval ix db Lq.dIns = eval ix db Lq.cap' - eval ix db Lq.cap := by
        unfold Lq.dIns; conv => lhs; unfold eval
        rw [hgn]; simp only [ite_true]; exact ev_sub le' cl
      simp only [hgn, ite_true]
      rw [ev_add h2, mod_small h2]; simp only [eval, u64, u64At] at *; omega
  have hdk := g (c := hasOne 2 24 0) (e := E_DEXMM) (by simp [liquidate])
  refine ⟨⟨fr, hmz', by simpa only [act, active, evalC, eval, beq_iff_eq] using hac, ncv, nact⟩, by rw [d88]; omega, ?_, fun B => ?_, ?_⟩
  rotate_left 2
  · refine capB_of (TI := [2]) hd.symm P lq_idx (low_ok (by decide)).1 (low_ok (by decide)).2 (by simp)
      (fun i hi => ?_) (fun i hi hn => ?_) (fun i hi h0 h => ?_) (fun _ => ?_)
    · simp only [List.mem_singleton] at hi; subst hi
      exact ⟨⟨hpf.1, hpf.2.1, hpf.2.2⟩, keyAt_eq (by simpa only [hasOne, evalC, eval, beq_iff_eq] using hdk)⟩
    · simp only [List.mem_cons, List.not_mem_nil, or_false, List.mem_singleton] at hi hn
      rcases hi with rfl | rfl | rfl
      · intro h; have := h.2.2; rw [hdx.2.2] at this; simp [DEX, PFL] at this
      · intro h; have := h.2.2; rw [hmk.2.2] at this; simp [MARKET, PFL] at this
      · exact absurd rfl hn
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      have m0 : ∀ i, i = 1 ∨ i = 2 → rd (post (ix.key i)).data 0 4 = rd (db (ix.key i)).data 0 4 := fun i hi' => by
        rw [pe, ← hd]; exact rd_miss _ _ i 0 4 _ _ (K i (by rcases hi' with rfl | rfl <;> simp))
          (by rcases hi' with rfl | rfl <;> simp [liquidate, lk, lk1])
      rcases hi with rfl | rfl | rfl
      · exact h0 rfl
      · have := h.2.2; rw [m0 1 (.inl rfl), hmk.2.2] at this; simp [DEX, MARKET] at this
      · have := h.2.2; rw [m0 2 (.inr rfl), hpf.2.2] at this; simp [DEX, PFL] at this
    · simp only [List.map_cons, List.map_nil, List.sum_cons, List.sum_nil, capE]; omega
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

/-- (c') the solvency slack around a liquidation: + fee when the equity covers loss + fee, else equity - loss -/
theorem lq_slack {W : World} {ix : Ix} {db post : Db} (r : run W liquidate ix db = .ok post) (fs : List Key) (nfs : fs.Nodup)
    (h2 : ix.key 2 ∈ fs) (hfs : ∀ f ∈ fs, isPflA ix.prog (db f)) :
    let f := db (ix.key 2); let m := db (ix.key 1); let fee := notl f (markOf m) * u64At m 144 / BPS
    slack post (ix.key 0) (ix.key 1) fs = slack db (ix.key 0) (ix.key 1) fs +
      (if owes f m + fee ≤ claim f m then (fee : Int) else (claim f m : Int) - (owes f m : Int)) := by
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
  have hfits : ∀ c ∈ fits 2 1 136 (mark 1) Lq.cap, evalC ix db c = true := fun c hc =>
    g (e := E_OVERFLOW) (by
      unfold liquidate; exact List.mem_append_left _ (List.mem_append_right _ (List.mem_map_of_mem (f := fun x => (x, E_OVERFLOW)) hc)))
  have ff : mulDiv (eval ix db (notional 2 (mark 1))) (eval ix db (u64 1 144)) (eval ix db (V.lit BPS)) < W64 :=
    of_decide_eq_true (g (c := .mdFits (notional 2 Lq.px) (u64 1 144) (V.lit BPS)) (e := E_OVERFLOW) (by simp [liquidate]))
  have fo : eval ix db (loss 2 (mark 1)) + eval ix db (V.mulDiv (notional 2 (mark 1)) (u64 1 144) (V.lit BPS)) < W64 :=
    of_decide_eq_true (g (c := C.noCarry (loss 2 Lq.px) (V.mulDiv (notional 2 Lq.px) (u64 1 144) (V.lit BPS))) (e := E_OVERFLOW) (by simp [liquidate]))
  simp only [isDex, isPfl, isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hpf hmk
  have L := legRead (px := mark 1) (ev_u64 ix db 1 80) hfits
  have fc : eval ix db Lq.cap + eval ix db (gain 2 (mark 1)) < W64 :=
    of_decide_eq_true (hfits (C.noCarry Lq.cap (gain 2 (mark 1))) (by simp [fits]))
  have K := keysOkS ix liquidate.effs [0, 1, 2] lq_idx hk
  have A2 := acct_post hd.symm P hpf.1
  have A0 := acct_post hd.symm P hdx.1
  have A1 := acct_post hd.symm P hmk.1
  -- the values, read
  have X : eval ix db (mark 1) = markOf (db (ix.key 1)) := rfl
  have eE : eval ix db Lq.eq = claim (db (ix.key 2)) (db (ix.key 1)) := by
    rw [show Lq.eq = V.add Lq.cap (gain 2 (mark 1)) from rfl, ev_add fc, L.gainE, X]; rfl
  have oE : eval ix db Lq.owe = owes (db (ix.key 2)) (db (ix.key 1)) + notl (db (ix.key 2)) (markOf (db (ix.key 1))) * u64At (db (ix.key 1)) 144 / BPS := by
    rw [show Lq.owe = V.add (loss 2 (mark 1)) (V.mulDiv (notional 2 (mark 1)) (u64 1 144) (V.lit BPS)) from rfl, ev_add fo, L.lossE,
      ev_md ff, L.notlE, X]; rfl
  have cl : eval ix db Lq.cap' = if eval ix db Lq.owe ≤ eval ix db Lq.eq then eval ix db Lq.eq - eval ix db Lq.owe else 0 := by
    unfold Lq.cap'; conv => lhs; unfold eval
    simp only [evalC, decide_eq_true_eq]; split
    · next hle => exact ev_sub hle (by simp only [Lq.eq, eval]; exact Nat.mod_lt _ (by decide))
    · rfl
  have cl' : eval ix db Lq.cap' < W64 := by
    unfold Lq.cap'; simp only [eval]; split
    · exact Nat.mod_lt _ (by decide)
    · simp [W64]
  have capE : capOf (post (ix.key 2)) = eval ix db Lq.cap' := by
    simp only [capOf, u64At, A2.2]; rw [← hd, rd_hit _ _ 2 88 8 _ _ _ (K 2 (by simp)) rfl (by have := hpf.2.1; omega)]; exact mod_small cl'
  have a0 : rd (post (ix.key 2)).data 144 1 = 0 := by
    rw [A2.2, ← hd, rd_hit _ _ 2 144 1 _ _ _ (K 2 (by simp)) rfl (by have := hpf.2.1; omega)]; simp [eval]
  have mk80 : markOf (post (ix.key 1)) = markOf (db (ix.key 1)) := by
    simp only [markOf, u64At, A1.2]; rw [← hd]; exact rd_miss _ _ 1 80 8 _ _ (K 1 (by simp)) (by simp [liquidate, lk, lk1])
  have vb : u64At (post (ix.key 0)) 88 = u64At (db (ix.key 0)) 88 := by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_miss _ _ 0 88 8 _ _ (K 0 (by simp)) (by simp [liquidate, lk, lk1])
  have post2 : claim (post (ix.key 2)) (post (ix.key 1)) = eval ix db Lq.cap' ∧ owes (post (ix.key 2)) (post (ix.key 1)) = 0 := by
    simp only [claim, owes, gainOf, lossOf, gainL, lossL, a0, capE]; simp
  -- the other portfolios of the list are untouched (accounts 0 / 1 are the Dex and the market)
  have oth : ∀ f ∈ fs.erase (ix.key 2), claim (post f) (post (ix.key 1)) = claim (db f) (db (ix.key 1)) ∧
      owes (post f) (post (ix.key 1)) = owes (db f) (db (ix.key 1)) := by
    intro f hf
    have fne := (List.Nodup.mem_erase_iff nfs).1 hf
    have hp := hfs f fne.2
    have um := untouched hd.symm P lq_idx hp.1 (by
      intro i hi e; simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl | rfl
      · have := hp.2.2; rw [← e, hdx.2.2] at this; simp [DEX, PFL] at this
      · have := hp.2.2; rw [← e, hmk.2.2] at this; simp [MARKET, PFL] at this
      · exact fne.1 e.symm)
    simp only [claim, owes, gainOf, lossOf, notl, capOf, qtyOf, entOf, u64At, mk80, um.2, and_self]
  have sC := sum_erase (fun f => claim (post f) (post (ix.key 1))) h2
  have sC' := sum_erase (fun f => claim (db f) (db (ix.key 1))) h2
  have sO := sum_erase (fun f => owes (post f) (post (ix.key 1))) h2
  have sO' := sum_erase (fun f => owes (db f) (db (ix.key 1))) h2
  have eC : ((fs.erase (ix.key 2)).map fun f => claim (post f) (post (ix.key 1))).sum = ((fs.erase (ix.key 2)).map fun f => claim (db f) (db (ix.key 1))).sum :=
    congrArg List.sum (List.map_congr_left fun f hf => (oth f hf).1)
  have eO : ((fs.erase (ix.key 2)).map fun f => owes (post f) (post (ix.key 1))).sum = ((fs.erase (ix.key 2)).map fun f => owes (db f) (db (ix.key 1))).sum :=
    congrArg List.sum (List.map_congr_left fun f hf => (oth f hf).2)
  simp only [slack]
  rw [sC, sC', sO, sO', eC, eO, vb, post2.1, post2.2, cl, eE, oE]
  split <;> omega

end Proofs
