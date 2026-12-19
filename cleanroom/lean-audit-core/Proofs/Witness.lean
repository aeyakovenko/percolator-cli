import Proofs.Main
import Impl.Fixtures
/-! Non-vacuity witnesses: the fixtures (Impl.Fixtures) run, by kernel evaluation (no native code). -/
namespace Proofs
open Svm Impl Audit

set_option maxRecDepth 100000

/-- a run against the do-nothing world: the effects -/
theorem run_idW {h : H} {ix : Ix} {db : Db} (hf : firstFail ix db h.checks = none)
    (ht : ∀ g t accs n ds, h.cpi = some (g, t, accs, n, ds) → ix.key t ≠ ix.prog) :
    run idW h ix db = .ok (applyE ix db h.effs db) := by
  unfold run; rw [hf]; simp only
  split
  · rfl
  · next g t accs n ds hc => split
                             · rw [if_neg (ht g t accs n ds hc)]; rfl
                             · rfl

def xD := xDep 500
def xO := xOrc 102000000 55
def xT := xTr 0 50000000

def xW := x7 700000000
theorem c_wd : core idW xW (db7 {}) = .ok (applyE xW (db7 {}) withdraw7.effs (db7 {})) := by
  unfold core; rw [if_neg (by decide +kernel), show rd xW.data 0 1 = 7 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by
    have : withdraw7.cpi = some (.eq (.lit 0) (.lit 0), 6, [5, 4, 3, 5], 10, [(0, 1, .lit 12), (1, 8, W7.amt), (9, 1, .fld 0 6 1)]) := rfl
    rw [this] at hc; cases hc; decide +kernel
theorem c_dep : core idW xD (db {}) = .ok (applyE xD (db {}) deposit.effs (db {})) := by
  unfold core; rw [if_neg (by decide +kernel), show rd xD.data 0 1 = 1 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by simp [deposit] at hc; rw [← hc.2.1]; decide +kernel
theorem c_orc : core idW xO (db {}) = .ok (applyE xO (db {}) oracle.effs (db {})) := by
  unfold core; rw [if_neg (by decide +kernel), show rd xO.data 0 1 = 4 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by simp [oracle] at hc
theorem c_lq : core idW xLq (db fQ) = .ok (applyE xLq (db fQ) liquidate.effs (db fQ)) := by
  unfold core; rw [if_neg (by decide +kernel), show rd xLq.data 0 1 = 12 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by simp [liquidate] at hc
theorem c_tr : core idW xT (db {}) = .ok (applyE xT (db {}) trade.effs (db {})) := by
  unfold core; rw [if_neg (by decide +kernel), show rd xT.data 0 1 = 23 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by simp [trade] at hc

/-- (a) the books move: a deposit changes a Dex's totals on a trace that keeps them balanced -/
theorem nv_books : ∃ W p db post, Books p db ∧ Reach W p (core W) db post ∧ ∃ d, isDexA p (db d) ∧ u64At (post d) 96 ≠ u64At (db d) 96 :=
  ⟨idW, PROG, db {}, _, fun d hd => by
    by_cases h1 : d = 1
    · subst h1; decide +kernel
    · exfalso; unfold isDexA Impl.db at hd; rw [if_neg h1] at hd
      by_cases h2 : d = 2
      · rw [if_pos h2] at hd; exact absurd hd.2.2 (by decide +kernel)
      rw [if_neg h2] at hd; by_cases h3 : d = 3
      · rw [if_pos h3] at hd; exact absurd hd.2.2 (by decide +kernel)
      rw [if_neg h3] at hd; by_cases h5 : d = 5
      · rw [if_pos h5] at hd; exact absurd hd.2.2 (by decide +kernel)
      rw [if_neg h5] at hd; by_cases h6 : d = 6
      · rw [if_pos h6] at hd; exact absurd hd.1 (by decide +kernel)
      rw [if_neg h6] at hd; exact absurd hd.1 (by decide +kernel),
    .own xD (.refl _) rfl c_dep, 1, by unfold isDexA; decide +kernel, by decide +kernel⟩
/-- (b) a withdrawal with an open leg succeeds and lowers the capital -/
theorem nv_wd : ∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 7 ∧ act (db (ix.key 1)) ∧ capOf (post (ix.key 1)) < capOf (db (ix.key 1)) :=
  ⟨idW, PROG, xW, db7 {}, _, ⟨rfl, c_wd⟩, by decide +kernel, by unfold act; decide +kernel, by unfold capOf; decide +kernel⟩
/-- (c) a liquidation succeeds -/
theorem nv_lq : ∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 12 :=
  ⟨idW, PROG, xLq, db fQ, _, ⟨rfl, c_lq⟩, by decide +kernel⟩
/-- (d) the LP side of a trade changes without its owner signing (its matcher ctx speaks for it) -/
theorem nv_tr : ∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 23 ∧ act (post (ix.key 4)) ∧ ¬ act (db (ix.key 4)) :=
  ⟨idW, PROG, xT, db {}, _, ⟨rfl, c_tr⟩, by decide +kernel, by unfold act; decide +kernel, by unfold act; decide +kernel⟩
/-- (e) the oracle moves the mark -/
theorem nv_orc : ∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 4 ∧ markOf (post (ix.key 0)) ≠ markOf (db (ix.key 0)) :=
  ⟨idW, PROG, xO, db {}, _, ⟨rfl, c_orc⟩, by decide +kernel, by unfold markOf; decide +kernel⟩

/-- (f) the buffer's premises: the fixture's long (50 at 100, capital 1e9) and a fall to 96 -/
theorem nv_buf : ∃ (a m : Acct) (p1 p2 : Nat), act a ∧ rd a.data 145 1 = 0 ∧ p2 < p1 ∧ u64At m 136 ≤ u64At m 128 ∧
    qtyOf a * (p1 - p2) / SCALE + 2 + notl a p1 * u64At m 136 / BPS ≤ notl a p1 * u64At m 128 / BPS ∧ Covers a m 128 p1 :=
  ⟨db fL 3, db fL 2, 100000000, 96000000, by unfold act; decide +kernel, by decide +kernel, by decide, by unfold u64At; decide +kernel,
    by unfold qtyOf notl notlL u64At; decide +kernel, by unfold Covers lossOf lossL gainOf gainL notl notlL capOf qtyOf entOf pnlL u64At; decide +kernel⟩

theorem c_lqS : core idW xLq (db fS) = .ok (applyE xLq (db fS) liquidate.effs (db fS)) := by
  unfold core; rw [if_neg (by decide +kernel), show rd xLq.data 0 1 = 12 by decide +kernel]
  exact run_idW (by decide +kernel) fun g t accs n ds hc => by simp [liquidate] at hc

/-- the toy liquidation turns the solvent fixture fS insolvent: slack 0 -> -1.5e8 -/
theorem breaks : SolvencyBreaks :=
  ⟨idW, PROG, xLq, db fS, _, [3, 5], ⟨rfl, c_lqS⟩, by decide +kernel, by decide,
    fun f hf => by simp only [List.mem_cons, List.not_mem_nil, or_false] at hf; rcases hf with rfl | rfl <;> (unfold isPflA; decide +kernel),
    by unfold slack claim owes capOf gainOf lossOf gainL lossL pnlL qtyOf entOf markOf u64At; decide +kernel,
    by unfold slack claim owes capOf gainOf lossOf gainL lossL pnlL qtyOf entOf markOf u64At; decide +kernel⟩

theorem nv : NV := ⟨nv_books, nv_wd, nv_lq, nv_tr, nv_orc, nv_buf⟩

theorem audit_core : AuditAll := ⟨core_promises, fun _ _ ix db post _ r => (wd_prom r).1, margin_buffer, nv, breaks⟩

end Proofs
