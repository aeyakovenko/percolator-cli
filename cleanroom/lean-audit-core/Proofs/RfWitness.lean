import Proofs.RfSolv
import Proofs.Witness
import Impl.FixturesR
/-! RefreshLeg's non-vacuity: the fixtures' settles repay fronting (insurance up) and front a winner (insurance down). -/
namespace Proofs
open Svm Impl Audit

set_option maxRecDepth 100000

theorem c_rf {d : Db} (hf : firstFail xR d refresh.checks = none) : coreAll2 idW xR d = .ok (applyE xR d refresh.effs d) := by
  unfold coreAll2 coreAll; rw [if_neg (by decide +kernel), if_neg (by decide +kernel), if_neg (by decide +kernel),
    if_pos (by decide +kernel)]
  exact run_idW hf fun g t accs n ds hc => by simp [refresh] at hc

theorem solv_fix {dx mk pf : Acct} (h : u64At dx 96 + u64At dx 104 + u64At dx 112 + u64At dx 128 ≤ u64At dx 88)
    (hm : rd mk.data 0 4 ≠ DEX) (hp : rd pf.data 0 4 ≠ DEX) (ho : (⟨0, 0, ByteArray.empty⟩ : Acct).owner ≠ PROG) :
    SystemSolvent PROG (dbFix dx mk pf) := by
  intro d hd; unfold dbFix at hd ⊢
  by_cases h1 : d = 41
  · rw [if_pos h1]; exact h
  rw [if_neg h1] at hd; by_cases h2 : d = 42
  · rw [if_pos h2] at hd; exact absurd hd.2.2 hm
  rw [if_neg h2] at hd; by_cases h3 : d = 43
  · rw [if_pos h3] at hd; exact absurd hd.2.2 hp
  rw [if_neg h3] at hd; exact absurd hd.1 ho

theorem hf1 : firstFail xR dbRp refresh.checks = none := by decide +kernel
theorem hf2 : firstFail xR dbFr refresh.checks = none := by decide +kernel
theorem ho0 : (⟨0, 0, ByteArray.empty⟩ : Acct).owner ≠ PROG := by decide
theorem s1 : SystemSolvent PROG dbRp := solv_fix (by unfold u64At; decide +kernel) (by decide +kernel) (by decide +kernel) ho0
theorem s2 : SystemSolvent PROG dbFr := solv_fix (by unfold u64At; decide +kernel) (by decide +kernel) (by decide +kernel) ho0
theorem q1 : run idW refresh xR dbRp = .ok (applyE xR dbRp refresh.effs dbRp) := run_idW hf1 fun _ _ _ _ _ hc => by simp [refresh] at hc
theorem q2 : run idW refresh xR dbFr = .ok (applyE xR dbFr refresh.effs dbFr) := run_idW hf2 fun _ _ _ _ _ hc => by simp [refresh] at hc
theorem up1 : u64At (dbRp (xR.key 0)) 104 < u64At (applyE xR dbRp refresh.effs dbRp (xR.key 0)) 104 := by
  unfold u64At; decide +kernel
theorem dn2 : u64At (applyE xR dbFr refresh.effs dbFr (xR.key 0)) 104 < u64At (dbFr (xR.key 0)) 104 := by
  unfold u64At; decide +kernel
theorem op10 : opOf xR = 10 := by decide +kernel

theorem rf_nv : RefreshNV :=
  ⟨⟨idW, PROG, xR, dbRp, _, rfl, c_rf hf1, op10, s1, rf_solv q1 s1, up1⟩,
   ⟨idW, PROG, xR, dbFr, _, rfl, c_rf hf2, op10, s2, rf_solv q2 s2, dn2⟩⟩

end Proofs
