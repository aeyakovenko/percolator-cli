import Proofs.Inv
/-! Withdraw. -/
namespace Proofs
open Svm Impl Audit

theorem rd8_lt (d : ByteArray) (o : Nat) : rd d o 8 < 2 ^ 64 := rd_lt 8 d o
theorem wsub8 {a b : Nat} (h : b ≤ a) (ha : a < 2 ^ 64) : (a + (W64 - b)) % W64 % 256 ^ 8 = a - b := by
  simp only [W64, show (256 : Nat) ^ 8 = 2 ^ 64 by decide, Nat.mod_mod]
  rw [show a + (2 ^ 64 - b) = (a - b) + 2 ^ 64 by omega, Nat.add_mod_right, Nat.mod_eq_of_lt (by omega)]

theorem wd_idx : ∀ e ∈ withdraw.effs, e.idx = 0 ∨ e.idx = 1 := by simp [withdraw, E.idx]

/-- what a passing withdraw's checks give -/
theorem wd_checks {ix : Ix} {db : Db} (ok : Ok ix db withdraw.checks) :
    ix.key 0 ≠ ix.key 1 ∧ isPool ix.prog (db (ix.key 0)) ∧ isRec ix.prog (ix.key 0) (db (ix.key 1)) ∧
    keyAt (db (ix.key 1)) 48 = ix.key 2 ∧ ix.signs (ix.key 2) ∧ 0 < burnOf ix ∧ burnOf ix ≤ sh (db (ix.key 1)) ∧
    sh (db (ix.key 1)) ≤ tot (db (ix.key 0)) ∧
    (u64At (db (ix.key 0)) 152 ≠ 0 → u64At (db (ix.key 1)) 96 ≤ ix.slot ∧ burnOf ix ≤ u64At (db (ix.key 1)) 88) := by
  simp [Ok, withdraw, evalC, ne, lt, wh, owned, lenGe, magic, hasOne, tokenOk] at ok
  simp [eval, Wd.burn, Wd.v, Wd.S, Wd.cool, Wd.dly, Wd.delay, Wd.pend, u64, evalC, ne, BitVec.toNat_inj] at ok
  obtain ⟨hn, hd, -, -, -, hs, ho0, hl0, hm0, -, -, -, -, ho1, hl1, hm1, hp1, hw1, hb, hvs, hbv, -, -, -, hq1, hq2, hq3, -⟩ := ok
  have hs' : ix.signer.getD 2 false = true := by simpa [Array.getD_eq_getD_getElem?] using hs
  have h01 : ix.key 0 ≠ ix.key 1 := (hd 0 (by decide) 1 (by decide)).resolve_left (by decide)
  have hP : isPool ix.prog (db (ix.key 0)) := by refine ⟨ho0, hl0, ?_⟩; exact hm0
  have hR : isRec ix.prog (ix.key 0) (db (ix.key 1)) := by have a := keyAt_eq hp1; refine ⟨ho1, hl1, ?_, a⟩; exact hm1
  refine ⟨h01, hP, ?_, keyAt_eq hw1, signs_of hs' (by omega), Nat.pos_of_ne_zero hb, hbv, hvs,
    fun h => ⟨hq3.resolve_left h, hq2.resolve_left h⟩⟩
  exact hR

/-- the effects: the receipt and the pool total both drop by the burn; the receipt's magic, pool and owner stay -/
theorem wd_reads {ix : Ix} {db : Db} (ok : Ok ix db withdraw.checks) (d1 : Db) (hd : d1 = applyE ix db withdraw.effs db) :
    sh (d1 (ix.key 1)) = sh (db (ix.key 1)) - burnOf ix ∧ tot (d1 (ix.key 0)) = tot (db (ix.key 0)) - burnOf ix ∧
    (d1 (ix.key 1)).data.size = 136 ∧ rd (d1 (ix.key 1)).data 0 4 = rd (db (ix.key 1)).data 0 4 ∧
    rd (d1 (ix.key 1)).data 16 32 = rd (db (ix.key 1)).data 16 32 ∧ rd (d1 (ix.key 1)).data 48 32 = rd (db (ix.key 1)).data 48 32 ∧
    rd (d1 (ix.key 0)).data 0 4 = rd (db (ix.key 0)).data 0 4 := by
  obtain ⟨hk, ⟨-, hl0, -⟩, ⟨-, hl1, -⟩, -, -, -, hb, hvs, -⟩ := wd_checks ok
  have K := fun i hi => keysOk01 ix withdraw.effs wd_idx hk i hi
  subst hd
  refine ⟨?_, ?_, by rw [applyE_size]; exact hl1, rd_miss _ _ 1 0 4 _ _ (K 1 (.inr rfl)) rfl,
    rd_miss _ _ 1 16 32 _ _ (K 1 (.inr rfl)) rfl, rd_miss _ _ 1 48 32 _ _ (K 1 (.inr rfl)) rfl,
    rd_miss _ _ 0 0 4 _ _ (K 0 (.inl rfl)) rfl⟩
  · simp only [sh]; rw [rd_hit _ _ 1 8 8 _ _ _ (K 1 (.inr rfl)) rfl (by omega)]
    simp only [eval, Wd.newSh, Wd.v, Wd.burn, u64]; exact wsub8 hb (rd8_lt _ _)
  · simp only [tot]; rw [rd_hit _ _ 0 16 8 _ _ _ (K 0 (.inl rfl)) rfl (by omega)]
    simp only [eval, Wd.S, Wd.burn, u64]; exact wsub8 (Nat.le_trans hb hvs) (rd8_lt _ _)

theorem wd_prom {Wd : World} {ix : Ix} {db post : Db} (r : run Wd withdraw ix db = .ok post) :
    (Ledger ix.prog db → Ledger ix.prog post) ∧
    (∀ k, (db k).owner = ix.prog → k ≠ ix.key 0 → k ≠ ix.key 1 → (post k).data = (db k).data) ∧
    tot (post (ix.key 0)) + sh (db (ix.key 1)) = tot (db (ix.key 0)) + sh (post (ix.key 1)) ∧
    (∀ k, live ix.prog (db k) → (post k).data ≠ (db k).data → ix.signs (keyAt (db k) 48)) ∧
    (∀ k, live ix.prog (db k) → sh (post k) < sh (db k) → sh (db k) = sh (post k) + burnOf ix ∧
      (u64At (db (keyAt (db k) 16)) 152 ≠ 0 → u64At (db k) 96 ≤ ix.slot ∧ sh (db k) - sh (post k) ≤ u64At (db k) 88)) ∧
    (∀ k, live ix.prog (db k) → live ix.prog (post k)) ∧ (∀ k, live ix.prog (db k) → sh (post k) ≤ sh (db k)) ∧
    (Inv ix.prog db → Inv ix.prog post) := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db withdraw.effs db = d1 at P
  obtain ⟨hk, hP, hR, hw, hs, hb0, hb, hvs, hq⟩ := wd_checks ok
  obtain ⟨rs, rt, rl, rm, rp, rw, rm0⟩ := wd_reads ok d1 hd.symm
  have A1 := acct_post hd.symm P hR.1
  have A0 := acct_post hd.symm P hP.1
  have O := fun {k} (ho : (db k).owner = ix.prog) => other01 hd.symm wd_idx P ho
  have sh1 : sh (post (ix.key 1)) = sh (db (ix.key 1)) - burnOf ix := by rw [← rs]; simp only [sh, A1.2.1]
  have tt0 : tot (post (ix.key 0)) = tot (db (ix.key 0)) - burnOf ix := by rw [← rt]; simp only [tot, A0.2.1]
  have nl0 : ¬ live ix.prog (db (ix.key 0)) := fun h => by have := (live_iff.1 h).2.1; have := hP.2.1; omega
  have F : ∀ k, k ≠ ix.key 1 → k ≠ ix.key 0 → d1 k = db k := by
    intro k h1 h0; rw [← hd]; exact applyE_frame _ _ _ _ _ fun e he => by
      rcases wd_idx e he with x | x <;> rw [x]
      · exact Ne.symm h0
      · exact Ne.symm h1
  have Ow : ∀ k, (d1 k).owner = (db k).owner := by intro k; rw [← hd]; exact applyE_owner _ _ _ _ _
  have Sz : ∀ k, (d1 k).data.size = (db k).data.size := by intro k; rw [← hd]; exact applyE_size _ _ _ _ _
  have Lm : ∀ k, (d1 k).lamports = (db k).lamports := by
    intro k; rw [← hd]; exact applyE_lam _ _ _ _ _ fun e he => by simp [withdraw] at he; rcases he with h | h | h | h | h | h | h <;> exact ⟨_, _, _, _, h⟩
  have HR : ∀ q, isRec ix.prog q (d1 (ix.key 1)) → q = ix.key 0 := by
    intro q hq; rw [← hq.2.2.2, ← hR.2.2.2]; simp only [keyAt, rp]
  have VC : sh (d1 (ix.key 1)) + tot (db (ix.key 0)) ≤
      (if isRec ix.prog (ix.key 0) (db (ix.key 1)) then sh (db (ix.key 1)) else 0) + tot (d1 (ix.key 0)) := by
    rw [if_pos hR]; omega
  have LT := fun L => ledger_two _ db d1 (ix.key 1) (ix.key 0) F Ow Sz hR.2.1 hP.2.1 rm0 HR VC L
  refine ⟨fun L => P.ledger (LT L), frame01 _ hd.symm wd_idx P, by omega, ?_, ?_, ?_, ?_,
    fun I => inv_post P (inv_two LT F Ow Sz Lm hR.2.1 hP rm0 HR I)⟩
  · intro k hl hne
    by_cases h0 : k = ix.key 0
    · subst h0; exact absurd hl nl0
    · by_cases h1 : k = ix.key 1
      · subst h1; rw [hw]; exact hs
      · exact absurd (O (live_iff.1 hl).1 h0 h1).1 hne
  · intro k hl hlt
    by_cases h0 : k = ix.key 0
    · subst h0; exact absurd hl nl0
    · by_cases h1 : k = ix.key 1
      · subst h1; refine ⟨by omega, fun hd' => ?_⟩
        rw [hR.2.2.2] at hd'; have := hq hd'; omega
      · simp only [sh, (O (live_iff.1 hl).1 h0 h1).1] at hlt; omega
  · intro k hl
    by_cases h0 : k = ix.key 0
    · subst h0; exact absurd hl nl0
    · by_cases h1 : k = ix.key 1
      · subst h1; refine live_iff.2 ⟨A1.1, ?_, ?_⟩
        · rw [A1.2.2]; exact hR.2.1
        · rw [A1.2.1, rm]; exact hR.2.2.1
      · obtain ⟨e, o⟩ := O (live_iff.1 hl).1 h0 h1
        have := live_iff.1 hl; exact live_iff.2 ⟨o, e ▸ this.2.1, e ▸ this.2.2⟩
  · intro k hl
    by_cases h0 : k = ix.key 0
    · subst h0; exact absurd hl nl0
    · by_cases h1 : k = ix.key 1
      · subst h1; omega
      · simp only [sh, (O (live_iff.1 hl).1 h0 h1).1]; exact Nat.le_refl _

end Proofs
