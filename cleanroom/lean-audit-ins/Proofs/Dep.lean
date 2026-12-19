import Proofs.Wd
/-! Deposit. -/
namespace Proofs
open Svm Impl Audit

attribute [local irreducible] Svm.rd Svm.mulDiv

theorem dep_idx : ∀ e ∈ deposit.effs, e.idx = 0 ∨ e.idx = 1 := by
  intro e he; simp only [deposit, zero17, List.mem_append, List.mem_map, List.mem_range] at he
  rcases he with ⟨a, _, rfl⟩ | he
  · simp [E.idx]
  · simp only [List.mem_cons, List.not_mem_nil, or_false] at he
    rcases he with h | h | h | h | h | h | h | h | h <;> subst h <;> simp [E.idx]

theorem mod64 {a : Nat} (h : a < W64) : a % W64 % 256 ^ 8 = a := by
  simp only [W64, show (256 : Nat) ^ 8 = 2 ^ 64 by decide, Nat.mod_mod]; exact Nat.mod_eq_of_lt h

theorem key32 (k : Key) : k.toNat % 256 ^ 32 = k.toNat :=
  Nat.mod_eq_of_lt (by have := k.isLt; simpa [show (256 : Nat) ^ 32 = 2 ^ 256 by decide] using this)

/-- the old shares the deposit adds to: 0 for a fresh receipt -/
def oldSh (a : Acct) : Nat := if rd a.data 0 4 = 0 then 0 else sh a

theorem dep_facts {ix : Ix} {db : Db} (ok : Ok ix db deposit.checks) (d1 : Db) (hd : d1 = applyE ix db deposit.effs db) :
    ix.key 0 ≠ ix.key 1 ∧ isPool ix.prog (db (ix.key 0)) ∧ (db (ix.key 1)).owner = ix.prog ∧ (db (ix.key 1)).data.size = 136 ∧
    ix.signs (ix.key 2) ∧
    (rd (db (ix.key 1)).data 0 4 = 0 ∨ (isRec ix.prog (ix.key 0) (db (ix.key 1)) ∧ keyAt (db (ix.key 1)) 48 = ix.key 2)) ∧
    sh (d1 (ix.key 1)) = oldSh (db (ix.key 1)) + eval ix db Dep.minted ∧
    (tot (db (ix.key 0)) = 0 → tot (d1 (ix.key 0)) = eval ix db Dep.nav + burnOf ix ∧ eval ix db Dep.minted ≤ burnOf ix) ∧
    (tot (db (ix.key 0)) ≠ 0 → tot (d1 (ix.key 0)) = tot (db (ix.key 0)) + eval ix db Dep.minted) ∧
    rd (d1 (ix.key 1)).data 0 4 = RECPT ∧ keyAt (d1 (ix.key 1)) 16 = ix.key 0 ∧ keyAt (d1 (ix.key 1)) 48 = ix.key 2 ∧
    rd (d1 (ix.key 0)).data 0 4 = rd (db (ix.key 0)).data 0 4 := by
  have ok' := ok
  simp [Ok, deposit, evalC, ne, lt, wh, owned, lenGe, magic, hasOne, tokenOk] at ok
  simp [eval, Dep.amt, Dep.S, Dep.fresh, Dep.first, Dep.old, Dep.minted, u64, evalC, ne, BitVec.toNat_inj] at ok
  obtain ⟨⟨hn, -⟩, hdis, -, -, hs, -, -, -, -, ho0, hl0, hm0, -, -, -, -, -, -, -, -, -, -, -, -, -, ho1, hl1,
    hf1, hf2, -, -, -, hf3, -, -, hr1, hr2, hr3, hold⟩ := ok
  have hk : ix.key 0 ≠ ix.key 1 := (hdis 0 (by decide) 1 (by decide)).resolve_left (by decide)
  have hs' : ix.signer.getD 2 false = true := by simpa [Array.getD_eq_getD_getElem?] using hs
  have K := fun i hi => keysOk01 ix deposit.effs dep_idx hk i hi
  have hP : isPool ix.prog (db (ix.key 0)) := by refine ⟨ho0, hl0, ?_⟩; exact hm0
  have hmint : eval ix db Dep.minted = if rd (db (ix.key 0)).data 16 8 = 0 then (rd ix.data 1 8 + (W64 - 1000)) % W64
      else mulDiv (eval ix db Dep.mA) (rd (db (ix.key 0)).data 16 8) (eval ix db Dep.mD) % W64 := by
    simp [Dep.minted, eval, evalC, Dep.first, Dep.S, Dep.amt, u64]
  have hold' : oldSh (db (ix.key 1)) + eval ix db Dep.minted < W64 := by rw [hmint]; simpa [oldSh, sh] using hold
  have holdE : eval ix db Dep.old = oldSh (db (ix.key 1)) := by
    simp only [Dep.old, eval, evalC, Dep.fresh, u64, oldSh, sh, beq_iff_eq]
  have htot : eval ix db Dep.newTot = if rd (db (ix.key 0)).data 16 8 = 0 then (eval ix db Dep.nav + rd ix.data 1 8) % W64
      else (rd (db (ix.key 0)).data 16 8 + eval ix db Dep.minted) % W64 := by
    simp only [Dep.newTot, eval, evalC, Dep.first, Dep.S, u64, Dep.amt, beq_iff_eq]
  subst hd
  refine ⟨hk, hP, ho1, hl1, signs_of hs' (by omega), ?_, ?_, ?_, ?_, ?_, ?_, ?_, rd_miss _ _ 0 0 4 _ _ (K 0 (.inl rfl)) rfl⟩
  · by_cases h0 : rd (db (ix.key 1)).data 0 4 = 0
    · exact .inl h0
    · refine .inr ⟨?_, keyAt_eq (hr3.resolve_left h0)⟩
      have a := keyAt_eq (hr2.resolve_left h0); refine ⟨ho1, hl1, ?_, a⟩; exact hr1.resolve_left h0
  · simp only [sh]; rw [rd_hit _ _ 1 8 8 _ _ _ (K 1 (.inr rfl)) rfl (by omega)]
    simp only [eval, Dep.newSh]; rw [holdE]; exact mod64 hold'
  · intro h0; simp only [tot] at h0 ⊢; rw [rd_hit _ _ 0 16 8 _ _ _ (K 0 (.inl rfl)) rfl (by omega)]
    have a1 := hf1.resolve_left (by simpa using h0); have a2 := hf2.resolve_left (by simpa using h0)
    refine ⟨?_, ?_⟩
    · rw [htot, if_pos h0]; exact mod64 a2
    · rw [hmint, if_pos h0]; simp only [burnOf]; have := rd8_lt ix.data 1; simp only [W64] at *; omega
  · intro h0; simp only [tot] at h0 ⊢; rw [rd_hit _ _ 0 16 8 _ _ _ (K 0 (.inl rfl)) rfl (by omega)]
    have a3 := hf3.resolve_left h0
    rw [htot, if_neg h0, hmint, if_neg h0]; exact mod64 (by simpa [h0] using a3)
  · rw [rd_hit _ _ 1 0 4 _ _ _ (K 1 (.inr rfl)) rfl (by omega)]; simp [eval, RECPT]
  · apply keyAt_eq; rw [rd_hit _ _ 1 16 32 _ _ _ (K 1 (.inr rfl)) rfl (by omega)]; exact key32 _
  · apply keyAt_eq; rw [rd_hit _ _ 1 48 32 _ _ _ (K 1 (.inr rfl)) rfl (by omega)]; exact key32 _

theorem dep_prom {Wd : World} {ix : Ix} {db post : Db} (r : run Wd deposit ix db = .ok post) :
    (Ledger ix.prog db → Ledger ix.prog post) ∧
    (∀ k, (db k).owner = ix.prog → k ≠ ix.key 0 → k ≠ ix.key 1 → (post k).data = (db k).data) ∧
    tot (db (ix.key 0)) + sh (post (ix.key 1))
      ≤ tot (post (ix.key 0)) + (if isRec ix.prog (ix.key 0) (db (ix.key 1)) then sh (db (ix.key 1)) else 0) ∧
    (∀ k, live ix.prog (db k) → (post k).data ≠ (db k).data → ix.signs (keyAt (db k) 48)) ∧
    (∀ k, live ix.prog (db k) → ¬ sh (post k) < sh (db k)) ∧
    (∀ k, live ix.prog (db k) → live ix.prog (post k)) ∧
    (Inv ix.prog db → Inv ix.prog post) := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db deposit.effs db = d1 at P
  obtain ⟨hk, hP, ho1, hl1, hs, hfr, rs, rt0, rt1, rm, rp, rw, rm0⟩ := dep_facts ok d1 hd.symm
  have A1 := acct_post hd.symm P ho1
  have A0 := acct_post hd.symm P hP.1
  have O := fun {k} (ho : (db k).owner = ix.prog) => other01 hd.symm dep_idx P ho
  have nl0 : ¬ live ix.prog (db (ix.key 0)) := fun h => by have := (live_iff.1 h).2.1; have := hP.2.1; omega
  -- the receipt's old live shares are `oldSh`
  have hold : (if isRec ix.prog (ix.key 0) (db (ix.key 1)) then sh (db (ix.key 1)) else 0) = oldSh (db (ix.key 1)) := by
    rcases hfr with h0 | ⟨hr, -⟩
    · have : ¬ isRec ix.prog (ix.key 0) (db (ix.key 1)) := fun h => by have := h.2.2.1; rw [h0] at this; simp [RECPT] at this
      rw [if_neg this]; simp [oldSh, h0]
    · rw [if_pos hr]; simp [oldSh, hr.2.2.1, RECPT]
  have sh1 : sh (post (ix.key 1)) = sh (d1 (ix.key 1)) := by simp only [sh, A1.2.1]
  have tt0 : tot (post (ix.key 0)) = tot (d1 (ix.key 0)) := by simp only [tot, A0.2.1]
  have VC : sh (d1 (ix.key 1)) + tot (db (ix.key 0)) ≤ oldSh (db (ix.key 1)) + tot (d1 (ix.key 0)) := by
    by_cases h0 : tot (db (ix.key 0)) = 0
    · have := rt0 h0; omega
    · have := rt1 h0; omega
  have F : ∀ k, k ≠ ix.key 1 → k ≠ ix.key 0 → d1 k = db k := by
    intro k h1 h0; rw [← hd]; exact applyE_frame _ _ _ _ _ fun e he => by
      rcases dep_idx e he with x | x <;> rw [x]
      · exact Ne.symm h0
      · exact Ne.symm h1
  have Ow : ∀ k, (d1 k).owner = (db k).owner := by intro k; rw [← hd]; exact applyE_owner _ _ _ _ _
  have Sz : ∀ k, (d1 k).data.size = (db k).data.size := by intro k; rw [← hd]; exact applyE_size _ _ _ _ _
  have Lm : ∀ k, (d1 k).lamports = (db k).lamports := by
    intro k; rw [← hd]; exact applyE_lam _ _ _ _ _ fun e he => by
      simp only [deposit, zero17, List.mem_append, List.mem_map, List.mem_range] at he
      rcases he with ⟨a, _, rfl⟩ | he
      · exact ⟨_, _, _, _, rfl⟩
      · simp only [List.mem_cons, List.not_mem_nil, or_false] at he
        rcases he with h | h | h | h | h | h | h | h | h <;> exact ⟨_, _, _, _, h⟩
  have HR : ∀ q, isRec ix.prog q (d1 (ix.key 1)) → q = ix.key 0 := by intro q hq; rw [← hq.2.2.2, rp]
  have LT := fun L => ledger_two _ db d1 (ix.key 1) (ix.key 0) F Ow Sz hl1 hP.2.1 rm0 HR (by rw [hold]; exact VC) L
  refine ⟨fun L => P.ledger (LT L), frame01 _ hd.symm dep_idx P, by rw [hold]; omega, ?_, ?_, ?_,
    fun I => inv_post P (inv_two LT F Ow Sz Lm hl1 hP rm0 HR I)⟩
  · intro k hl hne
    by_cases h0 : k = ix.key 0
    · subst h0; exact absurd hl nl0
    · by_cases h1 : k = ix.key 1
      · subst h1; rcases hfr with hz | ⟨-, hw⟩
        · have := (live_iff.1 hl).2.2; rw [hz] at this; simp [RECPT] at this
        · rw [hw]; exact hs
      · exact absurd (O (live_iff.1 hl).1 h0 h1).1 hne
  · intro k hl hlt
    by_cases h0 : k = ix.key 0
    · subst h0; exact absurd hl nl0
    · by_cases h1 : k = ix.key 1
      · subst h1; have : oldSh (db (ix.key 1)) = sh (db (ix.key 1)) := by
          have := (live_iff.1 hl).2.2; simp [oldSh, this, RECPT]
        omega
      · simp only [sh, (O (live_iff.1 hl).1 h0 h1).1] at hlt; omega
  · intro k hl
    by_cases h0 : k = ix.key 0
    · subst h0; exact absurd hl nl0
    · by_cases h1 : k = ix.key 1
      · subst h1; refine live_iff.2 ⟨A1.1, ?_, ?_⟩
        · rw [A1.2.2]; exact hl1
        · rw [A1.2.1, rm]
      · obtain ⟨e, o⟩ := O (live_iff.1 hl).1 h0 h1
        have := live_iff.1 hl; exact live_iff.2 ⟨o, e ▸ this.2.1, e ▸ this.2.2⟩

end Proofs
