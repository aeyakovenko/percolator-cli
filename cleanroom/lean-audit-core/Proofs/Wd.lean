import Proofs.Run
/-! WithdrawCollateral: initial margin kept at a fresh mark, the books move exactly, owner-only. -/
namespace Proofs
open Svm Impl Audit

theorem wd_idx : ∀ e ∈ withdraw.effs, e.idx = 0 ∨ e.idx = 1 := by simp [withdraw, E.idx]
theorem wd_idxS : ∀ e ∈ withdraw.effs, e.idx ∈ [0, 1] := by simp [withdraw, E.idx]

theorem wd_prom {W : World} {ix : Ix} {db post : Db} (r : run W withdraw ix db = .ok post) :
    (let m := post (ix.key 3); let f := post (ix.key 1)
      FreshAt m ix.slot ∧ Covers f m 128 (markOf m) ∧ (u64At m 136 ≤ u64At m 128 → Covers f m 136 (markOf m))) ∧
    u64At (post (ix.key 0)) 88 + u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104
      = u64At (db (ix.key 0)) 88 + u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 ∧
    (∀ k, isPflA ix.prog (db k) → (post k).data ≠ (db k).data → ix.signs (keyAt (db k) 56)) ∧
    (Books ix.prog db → Books ix.prog post) := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db withdraw.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ withdraw.checks) => ok (c, e) m
  -- the checks
  have nd := g (c := .nodup 7) (e := E_ALIAS) (by simp [withdraw])
  have k01 := nodup_ne nd (i := 0) (j := 1) (by decide) (by decide) (by decide)
  have k30 := nodup_ne nd (i := 3) (j := 0) (by decide) (by decide) (by decide)
  have k31 := nodup_ne nd (i := 3) (j := 1) (by decide) (by decide) (by decide)
  have hsz := g (c := .nAccsGe 7) (e := E_KEYS) (by simp [withdraw])
  have hs := g (c := .signer 2) (e := E_SIG) (by simp [withdraw])
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [withdraw])
  have hpf := g (c := isPfl 1) (e := E_MAGIC) (by simp [withdraw])
  have hmk := g (c := isMkt 3) (e := E_MAGIC) (by simp [withdraw])
  have how := g (c := hasOne 1 56 2) (e := E_OWNERMM) (by simp [withdraw])
  have fr := fresh_of (g (c := .noCarry (u64 3 88) (u64 3 112)) (e := E_OVERFLOW) (by simp [withdraw, fresh]))
    (g (c := .le .slot (.add (u64 3 88) (u64 3 112))) (e := E_STALE) (by simp [withdraw, fresh]))
  have ha1 := g (c := .le Wd.amt (u64 1 88)) (e := E_FUNDS) (by simp [withdraw])
  have ha2 := g (c := .le Wd.amt (u64 0 96)) (e := E_OVERFLOW) (by simp [withdraw])
  have ha3 := g (c := .le Wd.amt (u64 0 88)) (e := E_OVERFLOW) (by simp [withdraw])
  have hfits : ∀ c ∈ fits 1 3 128 (mark 3) Wd.cap', evalC ix db c = true := fun c hc =>
    g (e := E_OVERFLOW) (by simp only [withdraw, List.mem_append, List.mem_map]; exact .inl (.inr ⟨c, hc, rfl⟩))
  have hcov := g (c := covers 1 3 128 (mark 3) Wd.cap') (e := E_MARGIN) (by simp [withdraw])
  simp only [evalC, decide_eq_true_eq] at ha1 ha2 ha3
  simp only [isDex, isPfl, isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hpf hmk
  have L := legRead (ev_u64 ix db 3 80) hfits
  have cv := (covers_iff L hfits).1 hcov
  have hcap : eval ix db Wd.cap' = u64At (db (ix.key 1)) 88 - rd ix.data 1 8 := ev_sub ha1 (ev_u64 _ _ _ _)
  -- the effects
  have K1 := keysOk01 ix withdraw.effs wd_idx k01 1 (.inr rfl)
  have K0 := keysOk01 ix withdraw.effs wd_idx k01 0 (.inl rfl)
  have A1 := acct_post hd.symm P hpf.1
  have A0 := acct_post hd.symm P hdx.1
  have e3 : d1 (ix.key 3) = db (ix.key 3) := hd ▸ applyE_frame ix db _ db _ fun e he => by
    rcases wd_idx e he with x | x <;> rw [x]
    · exact Ne.symm k30
    · exact Ne.symm k31
  have A3 := acct_post hd.symm P hmk.1
  have m3 : (post (ix.key 3)).data = (db (ix.key 3)).data := by rw [A3.2, e3]
  have r88 : u64At (post (ix.key 1)) 88 = u64At (db (ix.key 1)) 88 - rd ix.data 1 8 := by
    simp only [u64At, A1.2]; rw [← hd, rd_hit _ _ 1 88 8 _ _ _ K1 rfl (by have := hpf.2.1; omega), hcap]
    exact mod_small (by have := rd8 (db (ix.key 1)).data 88; simp [u64At] at *; omega)
  have rl : ∀ o w, 96 ≤ o → rd (post (ix.key 1)).data o w = rd (db (ix.key 1)).data o w := by
    intro o w ho; simp only [A1.2]; rw [← hd]; exact rd_miss _ _ 1 o w _ _ K1 (by simp [withdraw, lk, lk1, show ¬ 88 = o by omega, show 88 + 8 ≤ o by omega])
  have LE := leg_eq (rl 144 1 (by omega)) (rl 145 1 (by omega)) (rl 192 8 (by omega)) (rl 200 8 (by omega))
  have X : markOf (post (ix.key 3)) = eval ix db (mark 3) := by simp only [markOf, u64At, m3]; rfl
  have U : ∀ o, u64At (post (ix.key 3)) o = u64At (db (ix.key 3)) o := fun o => by simp only [u64At, m3]
  have C128 : Covers (post (ix.key 1)) (post (ix.key 3)) 128 (markOf (post (ix.key 3))) := by
    simp only [Covers, capOf]; rw [X, (LE _).1, (LE _).2.1, (LE _).2.2, r88, U]; rw [hcap] at cv; exact cv
  -- the Dex
  have d96 : u64At (post (ix.key 0)) 96 = u64At (db (ix.key 0)) 96 - rd ix.data 1 8 := by
    simp only [u64At, A0.2]; rw [← hd, rd_hit _ _ 0 96 8 _ _ _ K0 rfl (by have := hdx.2.1; omega), ev_sub ha2 (ev_u64 _ _ _ _)]
    exact mod_small (by have := rd8 (db (ix.key 0)).data 96; simp [u64At, u64, eval] at *; omega)
  have d88 : u64At (post (ix.key 0)) 88 = u64At (db (ix.key 0)) 88 - rd ix.data 1 8 := by
    simp only [u64At, A0.2]; rw [← hd, rd_hit _ _ 0 88 8 _ _ _ K0 rfl (by have := hdx.2.1; omega), ev_sub ha3 (ev_u64 _ _ _ _)]
    exact mod_small (by have := rd8 (db (ix.key 0)).data 88; simp [u64At, u64, eval] at *; omega)
  have d104 : u64At (post (ix.key 0)) 104 = u64At (db (ix.key 0)) 104 := by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_miss _ _ 0 104 8 _ _ K0 (by simp [withdraw, lk, lk1])
  have hb2 : rd ix.data 1 8 ≤ u64At (db (ix.key 0)) 96 := ha2
  have hb3 : rd ix.data 1 8 ≤ u64At (db (ix.key 0)) 88 := ha3
  refine ⟨⟨by simp only [FreshAt, U]; exact fr, C128, fun hm => ?_⟩, by rw [d96, d88, d104]; omega, ?_, fun B => ?_⟩
  · have := req_mono (notl (post (ix.key 1)) (markOf (post (ix.key 3)))) _ _ hm; simp only [Covers] at C128 ⊢; omega
  · intro k hk hne
    obtain ⟨i, hi, rfl⟩ := changed_in hd.symm P wd_idxS hk.1 hne
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
    rcases hi with rfl | rfl
    · have := hk.2.2; rw [hdx.2.2] at this; simp [DEX, PFL] at this
    · have how' : rd (db (ix.key 1)).data 56 32 = (ix.key 2).toNat := by simpa only [hasOne, evalC, eval, beq_iff_eq] using how
      have hz : 7 ≤ ix.keys.size := by simpa only [evalC, decide_eq_true_eq] using hsz
      rw [keyAt_eq how']; exact signs_of hs (by omega)
  · refine books_of hd.symm P wd_idxS B (fun _ => ?_) fun i hi h0 => ?_
    · have := B _ ⟨hdx.1, hdx.2.1, hdx.2.2⟩; rw [d96, d88, d104]; omega
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl
      · exact absurd rfl h0
      · rw [A1.2, ← hd, rd_miss _ _ 1 0 4 _ _ K1 (by simp [withdraw, lk, lk1]), hpf.2.2]; simp [DEX, PFL]

end Proofs
