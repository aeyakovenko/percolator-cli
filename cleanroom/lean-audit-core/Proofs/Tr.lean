import Proofs.Cap
/-! TradeWithMatcher: a fresh mark, the price within the clamp and recorded, the books move exactly (fees to insurance),
owner-only (the taker signs; the LP side through its matcher ctx). -/
namespace Proofs
open Svm Impl Audit

theorem tr_idx : ∀ e ∈ trade.effs, e.idx ∈ [0, 1, 2, 4] := by simp [trade, E.idx]

theorem tr_prom {W : World} {ix : Ix} {db post : Db} (r : run W trade ix db = .ok post) :
    (FreshAt (db (ix.key 1)) ix.slot ∧ markOf (db (ix.key 1)) ≠ 0) ∧
    (let m := db (ix.key 1); let px := u64At (db (ix.key 5)) 16
      u64At m 160 ≤ BPS ∧ px * BPS ≤ markOf m * (BPS + u64At m 160) ∧ markOf m * (BPS - u64At m 160) ≤ px * BPS ∧
      entOf (post (ix.key 2)) = px ∧ entOf (post (ix.key 4)) = px) ∧
    u64At (post (ix.key 0)) 88 + u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104
      = u64At (db (ix.key 0)) 88 + u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 ∧
    (∀ k, isPflA ix.prog (db k) → (post k).data ≠ (db k).data →
      ix.signs (keyAt (db k) 56) ∨ ((db (keyAt (db k) 112)).owner ≠ ix.prog ∧ keyAt (db (keyAt (db k) 112)) 80 = k)) ∧
    (Books ix.prog db → Books ix.prog post) ∧ CapBoth ix.prog db post := by
  obtain ⟨ok, P, hc⟩ := post_of_run r
  have pe := hc rfl
  generalize hd : applyE ix db trade.effs db = d1 at P pe
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ trade.checks) => ok (c, e) m
  have nd := g (c := .nodup 7) (e := E_ALIAS) (by simp [trade])
  have S4 : ∀ i ∈ [0, 1, 2, 4], i < 7 := by simp
  have hk : ∀ i ∈ [0, 1, 2, 4], ∀ j ∈ [0, 1, 2, 4], i ≠ j → ix.key i ≠ ix.key j :=
    fun i hi j hj hij => nodup_ne nd (S4 i hi) (S4 j hj) hij
  have k5 : ∀ i ∈ [0, 1, 2, 4], ix.key i ≠ ix.key 5 := fun i hi => nodup_ne nd (S4 i hi) (by decide) (by
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hi; omega)
  have hsz := g (c := .nAccsGe 7) (e := E_KEYS) (by simp [trade])
  have hs := g (c := .signer 3) (e := E_SIG) (by simp [trade])
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [trade])
  have hmk := g (c := isMkt 1) (e := E_MAGIC) (by simp [trade])
  have hpa := g (c := isPfl 2) (e := E_MAGIC) (by simp [trade])
  have hpb := g (c := isPfl 4) (e := E_MAGIC) (by simp [trade])
  have how := g (c := hasOne 2 56 3) (e := E_OWNERMM) (by simp [trade])
  have hb5 := g (c := hasOne 4 112 5) (e := E_AUTH) (by simp [trade])
  have ho5 := g (c := .eq (V.owner 5) (V.key 6)) (e := E_AUTH) (by simp [trade])
  have hn6 := g (c := ne (V.key 6) V.prog) (e := E_AUTH) (by simp [trade])
  have h5b := g (c := hasOne 5 80 4) (e := E_AUTH) (by simp [trade])
  have fr := fresh_of (g (c := C.noCarry (u64 1 88) (u64 1 112)) (e := E_OVERFLOW) (by simp [trade, fresh]))
    (g (c := .le .slot (.add (u64 1 88) (u64 1 112))) (e := E_STALE) (by simp [trade, fresh]))
  have hmz := g (c := ne Tr.mk (.lit 0)) (e := E_STALE) (by simp [trade])
  have hmm : eval ix db Tr.mm ≤ BPS := of_decide_eq_true (g (c := .le Tr.mm (.lit BPS)) (e := E_PARAMS) (by simp [trade]))
  have f1 : mulDiv (eval ix db Tr.p) BPS 1 < W64 := of_decide_eq_true (g (c := mulF Tr.p (.lit BPS)) (e := E_OVERFLOW) (by simp [trade]))
  have f2 : mulDiv (eval ix db Tr.mk) (eval ix db (.add (.lit BPS) Tr.mm)) 1 < W64 := of_decide_eq_true (g (c := mulF Tr.mk (.add (.lit BPS) Tr.mm)) (e := E_OVERFLOW) (by simp [trade]))
  have c1 : eval ix db (mul Tr.p (.lit BPS)) ≤ eval ix db (mul Tr.mk (.add (.lit BPS) Tr.mm)) := of_decide_eq_true (g (c := .le (mul Tr.p (.lit BPS)) (mul Tr.mk (.add (.lit BPS) Tr.mm))) (e := E_EXEC) (by simp [trade]))
  have c2 : eval ix db (mul Tr.mk (.sub (.lit BPS) Tr.mm)) ≤ eval ix db (mul Tr.p (.lit BPS)) := of_decide_eq_true (g (c := .le (mul Tr.mk (.sub (.lit BPS) Tr.mm)) (mul Tr.p (.lit BPS))) (e := E_EXEC) (by simp [trade]))
  have ff : eval ix db Tr.fee + eval ix db Tr.fee < W64 := of_decide_eq_true (g (c := C.noCarry Tr.fee Tr.fee) (e := E_OVERFLOW) (by simp [trade]))
  have fc : eval ix db (.add Tr.fee Tr.fee) ≤ eval ix db (u64 0 96) := of_decide_eq_true (g (c := .le (.add Tr.fee Tr.fee) (u64 0 96)) (e := E_OVERFLOW) (by simp [trade]))
  have fi : eval ix db (u64 0 104) + eval ix db (.add Tr.fee Tr.fee) < W64 := of_decide_eq_true (g (c := C.noCarry (u64 0 104) (.add Tr.fee Tr.fee)) (e := E_OVERFLOW) (by simp [trade]))
  simp only [isDex, isMkt, isPfl, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hmk hpa hpb
  have hmz' : eval ix db Tr.mk ≠ 0 := by simpa [ne, evalC, eval] using hmz
  have K := keysOkS ix trade.effs [0, 1, 2, 4] tr_idx hk
  have A0 := acct_post hd.symm P hdx.1
  have A2 := acct_post hd.symm P hpa.1
  have A4 := acct_post hd.symm P hpb.1
  have l1 : eval ix db (V.lit 1) = 1 := rfl
  -- the clamp (the non-linear step as for the oracle: the lower product is below the upper one)
  have em' : rd (db (ix.key 1)).data 160 8 ≤ 10000 := hmm
  have sb : eval ix db (.sub (.lit BPS) Tr.mm) = BPS - eval ix db Tr.mm := ev_sub hmm (by simp [eval, BPS, W64])
  have ab : eval ix db (.add (.lit BPS) Tr.mm) = BPS + eval ix db Tr.mm := ev_add (by simp only [eval, Tr.mm, u64, BPS, W64]; omega)
  simp only [mulDiv, Nat.div_one] at f1 f2
  rw [ab] at f2
  have mono : eval ix db Tr.mk * (BPS - eval ix db Tr.mm) ≤ eval ix db Tr.mk * (BPS + eval ix db Tr.mm) :=
    Nat.mul_le_mul_left _ (by omega)
  simp only [mul] at c1 c2
  rw [ev_md (by simp only [mulDiv, l1, Nat.div_one]; exact f1), ev_md (by simp only [mulDiv, l1, Nat.div_one, ab]; exact f2), ab] at c1
  rw [ev_md (by simp only [mulDiv, l1, Nat.div_one, sb]; omega), ev_md (by simp only [mulDiv, l1, Nat.div_one]; exact f1), sb] at c2
  simp only [eval, Nat.div_one] at c1 c2
  -- the legs record the price
  have e2 : entOf (post (ix.key 2)) = u64At (db (ix.key 5)) 16 := by
    simp only [entOf, u64At, A2.2]; rw [← hd, rd_hit _ _ 2 200 8 _ _ _ (K 2 (by simp)) rfl (by have := hpa.2.1; omega)]
    exact mod_small (rd8 _ _)
  have e4 : entOf (post (ix.key 4)) = u64At (db (ix.key 5)) 16 := by
    simp only [entOf, u64At, A4.2]; rw [← hd, rd_hit _ _ 4 200 8 _ _ _ (K 4 (by simp)) rfl (by have := hpb.2.1; omega)]
    exact mod_small (rd8 _ _)
  -- the Dex
  have s0 : 112 ≤ (db (ix.key 0)).data.size := by have := hdx.2.1; omega
  have d88 : u64At (post (ix.key 0)) 88 = u64At (db (ix.key 0)) 88 := by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_miss _ _ 0 88 8 _ _ (K 0 (by simp)) (by simp [trade, lk, lk1])
  have d96 : u64At (post (ix.key 0)) 96 = u64At (db (ix.key 0)) 96 - (eval ix db Tr.fee + eval ix db Tr.fee) := by
    simp only [u64At, A0.2]; rw [← hd, rd_hit _ _ 0 96 8 _ _ _ (K 0 (by simp)) rfl (by omega)]
    rw [ev_sub fc (ev_u64 _ _ _ _), ev_add ff]; exact mod_small (by have := ev_u64 ix db 0 96; simp only [eval, u64] at *; omega)
  have d104 : u64At (post (ix.key 0)) 104 = u64At (db (ix.key 0)) 104 + (eval ix db Tr.fee + eval ix db Tr.fee) := by
    simp only [u64At, A0.2]; rw [← hd, rd_hit _ _ 0 104 8 _ _ _ (K 0 (by simp)) rfl (by omega)]
    rw [ev_add fi, ev_add ff]; rw [ev_add ff] at fi; exact mod_small fi
  rw [ev_add ff] at fc
  have fc' : eval ix db Tr.fee + eval ix db Tr.fee ≤ u64At (db (ix.key 0)) 96 := fc
  -- the capital: each side pays the fee, the Dex's totalCapital drops by both
  have fa : eval ix db Tr.fee ≤ eval ix db (u64 2 88) := of_decide_eq_true (g (c := .le Tr.fee (u64 2 88)) (e := E_FUNDS) (by simp [trade]))
  have fb : eval ix db Tr.fee ≤ eval ix db (u64 4 88) := of_decide_eq_true (g (c := .le Tr.fee (u64 4 88)) (e := E_FUNDS) (by simp [trade]))
  have pA : capOf (post (ix.key 2)) = capOf (db (ix.key 2)) - eval ix db Tr.fee := by
    simp only [capOf, u64At, A2.2]; rw [← hd, rd_hit _ _ 2 88 8 _ _ _ (K 2 (by simp)) rfl (by have := hpa.2.1; omega), ev_sub fa (ev_u64 _ _ _ _)]
    exact mod_small (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (rd8 _ _))
  have pB : capOf (post (ix.key 4)) = capOf (db (ix.key 4)) - eval ix db Tr.fee := by
    simp only [capOf, u64At, A4.2]; rw [← hd, rd_hit _ _ 4 88 8 _ _ _ (K 4 (by simp)) rfl (by have := hpb.2.1; omega), ev_sub fb (ev_u64 _ _ _ _)]
    exact mod_small (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (rd8 _ _))
  have fa' : eval ix db Tr.fee ≤ capOf (db (ix.key 2)) := fa
  have fb' : eval ix db Tr.fee ≤ capOf (db (ix.key 4)) := fb
  have hda := g (c := hasOne 2 24 0) (e := E_DEXMM) (by simp [trade])
  have hdb := g (c := hasOne 4 24 0) (e := E_DEXMM) (by simp [trade])
  refine ⟨⟨fr, hmz'⟩, ⟨hmm, c1, c2, e2, e4⟩, by rw [d88, d96, d104]; omega, ?_, fun B => ?_, ?_⟩
  rotate_left 2
  · have m0 : ∀ i, i = 1 ∨ i = 2 ∨ i = 4 → rd (post (ix.key i)).data 0 4 = rd (db (ix.key i)).data 0 4 := fun i hi' => by
      rw [pe, ← hd]; exact rd_miss _ _ i 0 4 _ _ (K i (by rcases hi' with rfl | rfl | rfl <;> simp))
        (by rcases hi' with rfl | rfl | rfl <;> simp [trade, lk, lk1])
    refine capB_of (TI := [2, 4]) hd.symm P tr_idx (low_ok (by decide)).1 (low_ok (by decide)).2
      (by simp only [List.map_cons, List.map_nil, List.nodup_cons, List.mem_singleton, List.not_mem_nil, not_false_eq_true,
        List.nodup_nil, and_true]; exact hk 2 (by simp) 4 (by simp) (by decide))
      (fun i hi => ?_) (fun i hi hn => ?_) (fun i hi h0 h => ?_) (fun _ => ?_)
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl
      · exact ⟨⟨hpa.1, hpa.2.1, hpa.2.2⟩, keyAt_eq (by simpa only [hasOne, evalC, eval, beq_iff_eq] using hda)⟩
      · exact ⟨⟨hpb.1, hpb.2.1, hpb.2.2⟩, keyAt_eq (by simpa only [hasOne, evalC, eval, beq_iff_eq] using hdb)⟩
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi hn
      rcases hi with rfl | rfl | rfl | rfl
      · intro h; have := h.2.2; rw [hdx.2.2] at this; simp [DEX, PFL] at this
      · intro h; have := h.2.2; rw [hmk.2.2] at this; simp [MARKET, PFL] at this
      · exact absurd (.inl rfl) hn
      · exact absurd (.inr rfl) hn
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl | rfl | rfl
      · exact h0 rfl
      · have := h.2.2; rw [m0 1 (.inl rfl), hmk.2.2] at this; simp [DEX, MARKET] at this
      · have := h.2.2; rw [m0 2 (.inr (.inl rfl)), hpa.2.2] at this; simp [DEX, PFL] at this
      · have := h.2.2; rw [m0 4 (.inr (.inr rfl)), hpb.2.2] at this; simp [DEX, PFL] at this
    · simp only [List.map_cons, List.map_nil, List.sum_cons, List.sum_nil, pA, pB, d96]; omega
  · intro k hk' hne
    obtain ⟨i, hi, rfl⟩ := changed_in hd.symm P tr_idx hk'.1 hne
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
    rcases hi with rfl | rfl | rfl | rfl
    · have := hk'.2.2; rw [hdx.2.2] at this; simp [DEX, PFL] at this
    · have := hk'.2.2; rw [hmk.2.2] at this; simp [MARKET, PFL] at this
    · left
      have how' : rd (db (ix.key 2)).data 56 32 = (ix.key 3).toNat := by simpa only [hasOne, evalC, eval, beq_iff_eq] using how
      have hz : 7 ≤ ix.keys.size := by simpa only [evalC, decide_eq_true_eq] using hsz
      rw [keyAt_eq how']; exact signs_of hs (by omega)
    · right
      have b5 : rd (db (ix.key 4)).data 112 32 = (ix.key 5).toNat := by simpa only [hasOne, evalC, eval, beq_iff_eq] using hb5
      have o5 : (db (ix.key 5)).owner.toNat = (ix.key 6).toNat := by simpa only [evalC, eval, beq_iff_eq] using ho5
      have n6 : (ix.key 6).toNat ≠ ix.prog.toNat := by simpa only [ne, evalC, eval, Bool.not_eq_true', beq_eq_false_iff_ne] using hn6
      have b4 : rd (db (ix.key 5)).data 80 32 = (ix.key 4).toNat := by simpa only [hasOne, evalC, eval, beq_iff_eq] using h5b
      rw [keyAt_eq b5, keyAt_eq b4]
      exact ⟨fun h => n6 (by rw [← o5, h]), rfl⟩
  · refine books_of hd.symm P tr_idx B (fun _ => ?_) fun i hi h0 => ?_
    · have := B _ ⟨hdx.1, hdx.2.1, hdx.2.2⟩; rw [d88, d96, d104]; omega
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl | rfl | rfl
      · exact absurd rfl h0
      · rw [pe, ← hd, rd_miss _ _ 1 0 4 _ _ (K 1 (by simp)) (by simp [trade, lk, lk1]), hmk.2.2]; simp [DEX, MARKET]
      · rw [pe, ← hd, rd_miss _ _ 2 0 4 _ _ (K 2 (by simp)) (by simp [trade, lk, lk1]), hpa.2.2]; simp [DEX, PFL]
      · rw [pe, ← hd, rd_miss _ _ 4 0 4 _ _ (K 4 (by simp)) (by simp [trade, lk, lk1]), hpb.2.2]; simp [DEX, PFL]

end Proofs
