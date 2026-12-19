import Proofs.Bk
import Proofs.Witness
import Impl.FixturesB
/-! The bankrupt branch's non-vacuity: the fixture's settle (shortfall 4e8 over a buffer of 1e8) keeps solvency. -/
namespace Proofs
open Svm Impl Audit

set_option maxRecDepth 100000

theorem r_bk : run idW settleB xB dbB = .ok (applyE xB dbB settleB.effs dbB) :=
  run_idW (by decide +kernel) fun g t accs n ds hc => by simp [settleB] at hc
theorem c_bk : coreAll2 idW xB dbB = .ok (applyE xB dbB settleB.effs dbB) := by
  unfold coreAll2; rw [if_neg (by decide +kernel), if_pos (by decide +kernel)]; exact r_bk

theorem solv_dbB : SystemSolvent PROG dbB := by
  intro d hd
  by_cases h1 : d = 41
  · subst h1; decide +kernel
  · exfalso; unfold isDexA dbB at hd; rw [if_neg h1] at hd
    by_cases h2 : d = 42
    · rw [if_pos h2] at hd; exact absurd hd.2.2 (by decide +kernel)
    rw [if_neg h2] at hd; by_cases h3 : d = 43
    · rw [if_pos h3] at hd; exact absurd hd.2.2 (by decide +kernel)
    rw [if_neg h3] at hd; exact absurd hd.1 (by decide +kernel)

theorem bk_nv : BankruptNV :=
  ⟨idW, PROG, xB, dbB, _, rfl, c_bk, by decide +kernel, solv_dbB,
    bk_solv r_bk solv_dbB,
    by unfold u64At; decide +kernel, by unfold u64At; decide +kernel⟩

end Proofs
