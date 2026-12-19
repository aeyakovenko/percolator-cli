import Proofs.Bk
/-! System solvency on every trace of the whole slice plus the bankrupt settle, given RefreshLeg's step. -/
namespace Proofs
open Svm Impl Audit

theorem coreAll2_run {W : World} {ix : Ix} {db post : Db} (r : coreAll2 W ix db = .ok post) :
    (run W settleB ix db = .ok post) ∨ (coreAll W ix db = .ok post) := by
  unfold coreAll2 at r; split at r
  · cases r
  · split at r
    · exact .inl r
    · exact .inr r

/-- SYSTEM SOLVENCY on every trace, from RefreshLeg's solvency step -/
theorem solv_trace_of (W : World) (p : Key)
    (hrf : ∀ ix db post, run W refresh ix db = .ok post → SystemSolvent ix.prog db → SystemSolvent ix.prog post) :
    SolvencyTrace W p := by
  intro db post B R
  induction R with
  | refl => exact B
  | own ix _ hp hr ih =>
    subst hp
    rcases coreAll2_run hr with h | h
    · exact bk_solv h ih
    · rcases coreAll_run h with ⟨-, h⟩ | ⟨-, h⟩
      · exact hrf _ _ _ h ih
      · exact solv_core h ih
  | other q ix _ hq hr ih => exact solv_other hq ((W q).2 _ _ _ hr) ih

end Proofs
