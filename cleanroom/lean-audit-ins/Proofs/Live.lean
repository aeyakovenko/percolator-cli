import Proofs.Safety
/-! Liveness: from pre-state facts, the request and the withdrawal succeed. -/
namespace Proofs
open Svm Impl Audit

attribute [local irreducible] Svm.rd

theorem keyAt_iff {a : Acct} {o : Nat} {k : Key} : keyAt a o = k ↔ rd a.data o 32 = k.toNat := by
  constructor
  · intro h; rw [← h]; simp only [keyAt, BitVec.toNat_ofNat]
    exact (Nat.mod_eq_of_lt (by have := rd_lt 32 a.data o; simpa [show (256 : Nat) ^ 32 = 2 ^ 256 by decide] using this)).symm
  · exact keyAt_eq

theorem md_le {a b s : Nat} (h : a ≤ s) : mulDiv a b s ≤ b := by
  unfold mulDiv
  rcases Nat.eq_zero_or_pos s with rfl | hs
  · simp
  · exact Nat.div_le_of_le_mul (Nat.mul_le_mul_right b h)

theorem ledger_one {p q r : Key} {db : Db} (L : Ledger p db) (hq : isPool p (db q)) (hr : isRec p q (db r)) :
    sh (db r) ≤ tot (db q) := by
  have := L q hq [r] (by simp) (fun x hx => by simp at hx; subst hx; exact hr); simpa using this

theorem getD_get {a : Array Bool} {i : Nat} (h : a.getD i false = true) : a[i]?.getD false = true := by
  simpa [Array.getD_eq_getD_getElem?] using h

theorem cash_lt (ix : Ix) (db : Db) : eval ix db Wd.cash < W64 := by
  simp only [Wd.cash, eval]; split
  · split <;> exact rd8_lt _ _
  · decide

theorem nav_lt (ix : Ix) (db : Db) : eval ix db Rq.nav < W64 := by
  simp only [Rq.nav, eval, sat, Impl.lt]; split
  · split
    · split
      · split
        · decide
        · exact Nat.mod_lt _ (by decide)
      · exact rd8_lt _ _
    · decide
  · decide

theorem wd_live (Wo : World) (p : Key) : WdLive Wo p := by
  intro ix db L ⟨B, Q⟩ C
  obtain ⟨hp, hop, hsz, hn, hd, hw, hs, htok, h9, hP, k24, k56, k88, k120, hR, k48, hb0, hbs, hcool⟩ := B
  subst hp
  have hvs := ledger_one L hP hR
  have W := fun i (hi : i ∈ [0, 1, 3, 4, 5, 7]) => getD_get (hw i hi)
  have hf : firstFail ix db withdraw.checks = none := by
    apply firstFail_of
    simp [withdraw, evalC, ne, wh, owned, lenGe, magic, hasOne, tokenOk]
    simp [eval, Wd.burn, Wd.v, Wd.S, Wd.cool, Wd.dly, Wd.delay, Wd.pend, u64, evalC, ne, BitVec.toNat_inj]
    simp only [burnOf, sh, tot, u64At] at hb0 hbs hvs hcool Q
    refine ⟨hn, fun x hx y hy => (Classical.em (x = y)).imp id (hd x hx y hy), by omega, W 0 (by simp), W 1 (by simp),
      getD_get hs, hP.1, hP.2.1, hP.2.2, keyAt_iff.1 k24, keyAt_iff.1 k56, keyAt_iff.1 k88, keyAt_iff.1 k120, hR.1, hR.2.1,
      hR.2.2.1, keyAt_iff.1 hR.2.2.2, keyAt_iff.1 k48, by omega, hvs, hbs, by omega, ?_, ?_, ?_, ?_, ?_, ?_,
      Nat.lt_of_le_of_lt (md_le (Nat.le_trans hbs hvs)) (cash_lt ix db), ?_, .inr (W 3 (by simp)), .inr (W 4 (by simp)),
      .inr (W 5 (by simp)), .inr (W 7 (by simp)), .inr htok⟩
    · by_cases h : rd (db (ix.key 0)).data 8 8 = 0
      · exact .inl h
      · exact .inr (hcool h).1
    · by_cases h : rd (db (ix.key 0)).data 8 8 = 0
      · exact .inl h
      · exact .inr (by rw [Nat.mod_eq_of_lt (hcool h).1]; exact (hcool h).2)
    · by_cases h : rd (db (ix.key 0)).data 152 8 = 0
      · exact .inl h
      · exact .inr (by have := (Q h).1; omega)
    · by_cases h : rd (db (ix.key 0)).data 152 8 = 0
      · exact .inl h
      · exact .inr (Q h).2.1
    · by_cases h : rd (db (ix.key 0)).data 152 8 = 0
      · exact .inl h
      · exact .inr (Q h).2.2
    · by_cases h : rd (db (ix.key 0)).data 152 8 = 0
      · exact .inl h
      · exact .inr (Nat.lt_of_le_of_lt (md_le (Q h).2.1) (rd8_lt _ _))
    · simp [Wd.minPay, eval, evalC, hsz]
  unfold ins; rw [if_neg (by omega)]; simp only [opOf] at hop; simp only [hop]
  unfold run; rw [hf]; simp only
  split
  · next hc => simp [withdraw] at hc
  · next g t accs n ds hc =>
    have ht : t = 9 := by simp [withdraw] at hc; exact hc.2.1.symm
    split
    · rw [if_neg (by rw [ht]; exact h9)]; exact C g t accs n ds hc
    · exact ⟨_, rfl⟩

theorem claim_no_exit (Wo : World) (p : Key) : ClaimNoExit Wo p :=
  fun ix db L B h0 C => wd_live Wo p ix db L ⟨B, fun h => absurd h0 h⟩ C

theorem rq_idx : ∀ e ∈ request.effs, e.idx = 0 ∨ e.idx = 1 := by
  intro e he; obtain ⟨o, w, v, rfl, -⟩ := rq_q e he; exact .inr rfl

theorem rq_ok {ix : Ix} {db : Db} {p : Key} (L : Ledger p db) (R : ReqOk p ix db) : firstFail ix db request.checks = none := by
  obtain ⟨hp, hop, hsz, hn, hd, hw, hs, hP, k88, hR, k48, hpend, hb0, hbs, hdel, hslot⟩ := R
  subst hp
  have hvs := ledger_one L hP hR
  apply firstFail_of
  simp [request, evalC, ne, owned, lenGe, magic, hasOne]
  simp [eval, Rq.sh, Rq.S, Rq.delay, u64, evalC, ne, BitVec.toNat_inj]
  simp only [burnOf, sh, tot, u64At] at hb0 hbs hvs hpend hdel hslot
  exact ⟨by omega, hn, fun x hx y hy => (Classical.em (x = y)).imp id (hd x hx y hy), hsz, getD_get hw, getD_get hs, hP.1, hP.2.1,
    hP.2.2, hR.1, hR.2.1, hR.2.2.1, keyAt_iff.1 hR.2.2.2, keyAt_iff.1 k48, by omega, by omega, keyAt_iff.1 k88, by omega,
    hbs, hpend, Nat.lt_of_le_of_lt (md_le (Nat.le_trans hbs hvs)) (nav_lt ix db), hslot⟩

theorem exit (Wo : World) (p : Key) : Exit Wo p := by
  intro ixR db L R
  have hf := rq_ok L R
  obtain ⟨hp, hop, hsz, hn, hd, hw, hs, hP, k88, hR, k48, hpend, hb0, hbs, hdel, hslot⟩ := R
  have run0 : run Wo request ixR db = .ok (applyE ixR db request.effs db) := by unfold run; rw [hf]; rfl
  have run1 : ins Wo ixR db = .ok (applyE ixR db request.effs db) := by
    unfold ins; rw [if_neg (by omega)]; simp only [opOf] at hop; simp only [hop]; exact run0
  subst hp
  have hk01 : ixR.key 0 ≠ ixR.key 1 := hd 0 (by decide) 1 (by decide) (by decide)
  have idx : ∀ e ∈ request.effs, e.idx = 0 ∨ e.idx = 1 := rq_idx
  have Fr : applyE ixR db request.effs db (ixR.key 0) = db (ixR.key 0) :=
    applyE_frame _ _ _ _ _ fun e he => by obtain ⟨o, w, v, rfl, -⟩ := rq_q e he; exact Ne.symm hk01
  refine ⟨_, run1, fun ixW B e0 e1 hbw hsl C => wd_live Wo _ ixW _ ((queue_prom run0 rfl rfl 1 rq_q).2.1 L) ⟨?_, ?_⟩ C⟩
  all_goals have F0 : applyE ixR db request.effs db (ixW.key 0) = db (ixW.key 0) := by rw [e0]; exact Fr
  all_goals have Lw := fun o w (h : o + w ≤ 88) => rd_low ixR db 1 88 request.effs db rq_q (ixW.key 1) o w h
  · obtain ⟨hp', hop', hsz', hn', hd', hw', hs', htok', h9', hP', k24', k56', k88', k120', hR', k48', hb0', hbs', hcool'⟩ := B
    have l0 := Lw 0 4 (by decide); have l8 := Lw 8 8 (by decide); have l16 := Lw 16 32 (by decide)
    have l48 := Lw 48 32 (by decide); have l80 := Lw 80 8 (by decide)
    refine ⟨hp', hop', hsz', hn', hd', hw', hs', htok', h9', by rw [F0]; exact hP', by rw [F0]; exact k24', by rw [F0]; exact k56',
      by rw [F0]; exact k88', by rw [F0]; exact k120', ?_, by simp only [keyAt, l48.1]; exact k48', hb0',
      by simp only [sh, l8.1]; exact hbs', by simp only [u64At, F0, l80.1]; exact hcool'⟩
    obtain ⟨a, b, c, d⟩ := hR'
    refine ⟨l0.2.1.trans a, l0.2.2.trans b, l0.1.trans c, ?_⟩
    simp only [keyAt, l16.1]; exact d
  · intro _
    have K := keysOk01 ixR request.effs idx hk01 1 (.inr rfl)
    have hl : 96 + 8 ≤ (db (ixR.key 1)).data.size := by have := hR.2.1; omega
    have pend : rd (applyE ixR db request.effs db (ixR.key 1)).data 88 8 = burnOf ixR := by
      rw [rd_hit _ _ 1 88 8 _ _ _ K rfl (by omega)]; simp only [eval, Rq.sh, burnOf]
      exact Nat.mod_eq_of_lt (by simpa using rd_lt 8 ixR.data 1)
    have unl : rd (applyE ixR db request.effs db (ixR.key 1)).data 96 8 = ixR.slot + u64At (db (ixR.key 0)) 152 := by
      rw [rd_hit _ _ 1 96 8 _ _ _ K rfl hl]; simp only [eval, Rq.delay, u64, u64At]
      exact mod64 hslot
    simp only [u64At, e1, pend, unl]; simp only [u64At] at hsl; omega

end Proofs
