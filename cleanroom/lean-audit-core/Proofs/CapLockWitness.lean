import Proofs.CapLock
import Proofs.RfWitness
/-! The capital + lock ledger's non-vacuity: the REPAY fixture's refresh (capital 1e9 -> 5e7, lock 0 -> 5e7,
totalCapital 2e9 -> 1.1e9) on a state whose ledger holds. -/
namespace Proofs
open Svm Impl Audit

set_option maxRecDepth 100000

/-- a fixture with one Dex (41) and one portfolio (43) of it: the ledger is that portfolio's capital + lock -/
theorem capL_fix {dx mk pf : Acct} (h : capLk pf ≤ u64At dx 96) (hm : rd mk.data 0 4 ≠ PFL) (hd : rd dx.data 0 4 ≠ PFL)
    (hmd : rd mk.data 0 4 ≠ DEX) (hpd : rd pf.data 0 4 ≠ DEX) (hk : keyAt pf 24 = 41) :
    CapLockLedger PROG (dbFix dx mk pf) := by
  have ho : (⟨0, 0, ByteArray.empty⟩ : Acct).owner ≠ PROG := by decide
  intro d hD fs nfs hfs
  have d41 : d = 41 := by
    unfold dbFix at hD; by_cases h1 : d = 41
    · exact h1
    rw [if_neg h1] at hD; by_cases h2 : d = 42
    · rw [if_pos h2] at hD; exact absurd hD.2.2 hmd
    rw [if_neg h2] at hD; by_cases h3 : d = 43
    · rw [if_pos h3] at hD; exact absurd hD.2.2 hpd
    rw [if_neg h3] at hD; exact absurd hD.1 ho
  subst d41
  have f43 : ∀ f ∈ fs, f = 43 := fun f hf => by
    have hP := (hfs f hf).1; unfold dbFix at hP; by_cases h1 : f = 41
    · rw [if_pos h1] at hP; exact absurd hP.2.2 hd
    rw [if_neg h1] at hP; by_cases h2 : f = 42
    · rw [if_pos h2] at hP; exact absurd hP.2.2 hm
    rw [if_neg h2] at hP; by_cases h3 : f = 43
    · exact h3
    rw [if_neg h3] at hP; exact absurd hP.1 ho
  have sub : fs.Sublist [43] := by
    match fs, nfs, f43 with
    | [], _, _ => exact List.nil_sublist _
    | [a], _, h => rw [h a (by simp)]; exact List.Sublist.refl _
    | a :: b :: _, n, h => rw [h a (by simp), h b (by simp)] at n; simp at n
  have := sub_sum_le (fun f => capOf (dbFix dx mk pf f) + u64At (dbFix dx mk pf f) 16) sub
  simp only [List.map_cons, List.map_nil, List.sum_cons, List.sum_nil, Nat.add_zero] at this
  have e : dbFix dx mk pf 43 = pf := rfl
  have e1 : dbFix dx mk pf 41 = dx := rfl
  rw [e] at this; rw [e1]; simp only [capLk] at h; omega

theorem capL_rp : CapLockLedger PROG dbRp :=
  capL_fix (by unfold capLk capOf u64At; decide +kernel) (by decide +kernel) (by decide +kernel) (by decide +kernel)
    (by decide +kernel) (keyAt_eq (by decide +kernel))

theorem lk_up : u64At (dbRp (xR.key 2)) 16 < u64At (applyE xR dbRp refresh.effs dbRp (xR.key 2)) 16 := by
  unfold u64At; decide +kernel
theorem cap_dn : u64At (applyE xR dbRp refresh.effs dbRp (xR.key 0)) 96 < u64At (dbRp (xR.key 0)) 96 := by
  unfold u64At; decide +kernel

theorem capL_nv : CapLockNV :=
  ⟨idW, PROG, xR, dbRp, _, rfl, c_rf hf1, op10, capL_rp, rf_capL q1 capL_rp, lk_up, cap_dn⟩

end Proofs
