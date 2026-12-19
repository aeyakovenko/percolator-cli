import Audit.Core
import Svm.CoreL
/-! u64 values without wrap, and the leg's PnL / margin terms read as the audit's natural-number arithmetic. -/
namespace Proofs
open Svm Impl Audit

theorem mod_small {a : Nat} (h : a < W64) : a % W64 = a := Nat.mod_eq_of_lt h
theorem rd8 (d : ByteArray) (o : Nat) : rd d o 8 < W64 := rd_lt 8 d o

theorem ev_u64 (ix : Ix) (db : Db) (i o : Nat) : eval ix db (u64 i o) < W64 := rd8 _ _
theorem ev_sub {ix : Ix} {db : Db} {a b : V} (hb : eval ix db b ≤ eval ix db a) (ha : eval ix db a < W64) :
    eval ix db (.sub a b) = eval ix db a - eval ix db b := by
  simp only [eval]; rw [show eval ix db a + (W64 - eval ix db b) = (eval ix db a - eval ix db b) + W64 by omega,
    Nat.add_mod_right, mod_small (by omega)]
theorem ev_add {ix : Ix} {db : Db} {a b : V} (h : eval ix db a + eval ix db b < W64) :
    eval ix db (.add a b) = eval ix db a + eval ix db b := by simp only [eval]; exact mod_small h
theorem ev_md {ix : Ix} {db : Db} {a b c : V} (h : mulDiv (eval ix db a) (eval ix db b) (eval ix db c) < W64) :
    eval ix db (.mulDiv a b c) = eval ix db a * eval ix db b / eval ix db c := by simp only [eval]; exact mod_small h

theorem leg_cases (ac sd q e x p : Nat) (hp : p = if ac = 1 then pnlL q e x else 0) (G : Prop) [Decidable G]
    (hG : G ↔ ((sd = 0 ∧ e ≤ x) ∨ (sd ≠ 0 ∧ ¬ e ≤ x))) :
    (if G then p else 0) = gainL ac sd q e x ∧ (if G then 0 else p) = lossL ac sd q e x := by
  simp only [gainL, lossL]
  by_cases g : G
  · have c := hG.1 g
    refine ⟨?_, by rw [if_pos g, if_neg (fun h => h.2 c)]⟩
    rw [if_pos g]; by_cases a : ac = 1
    · rw [hp, if_pos a, if_pos ⟨a, c⟩]
    · rw [hp, if_neg a, if_neg (fun h => a h.1)]
  · have c := fun h => g (hG.2 h)
    refine ⟨by rw [if_neg g, if_neg (fun h => c h.2)], ?_⟩
    rw [if_neg g]; by_cases a : ac = 1
    · rw [hp, if_pos a, if_pos ⟨a, c⟩]
    · rw [hp, if_neg a, if_neg (fun h => a h.1)]

/-- the leg of portfolio account `f` at a u64 price `px`, read through its fits checks -/
structure LegRead (ix : Ix) (db : Db) (f m o : Nat) (px : V) : Prop where
  gainE : eval ix db (gain f px) = gainOf (db (ix.key f)) (eval ix db px)
  lossE : eval ix db (loss f px) = lossOf (db (ix.key f)) (eval ix db px)
  notlE : eval ix db (notional f px) = Audit.notl (db (ix.key f)) (eval ix db px)
  reqE : eval ix db (req f m o px) = Audit.notl (db (ix.key f)) (eval ix db px) * u64At (db (ix.key m)) o / BPS

theorem legRead {ix : Ix} {db : Db} {f m o : Nat} {px cap : V} (hpx : eval ix db px < W64)
    (h : ∀ c ∈ fits f m o px cap, evalC ix db c = true) : LegRead ix db f m o px := by
  have h1 := h (.mdFits (qty f) (diff f px) (V.lit SCALE)) (by simp [fits])
  have h2 := h (.mdFits (qty f) px (V.lit SCALE)) (by simp [fits])
  have h3 := h (.mdFits (notional f px) (u64 m o) (V.lit BPS)) (by simp [fits])
  simp only [evalC, decide_eq_true_eq] at h1 h2 h3
  have he : eval ix db (entry f) < W64 := ev_u64 _ _ _ _
  have hd : eval ix db (diff f px) = if eval ix db (entry f) ≤ eval ix db px then eval ix db px - eval ix db (entry f)
      else eval ix db (entry f) - eval ix db px := by
    simp only [diff, up]; conv => lhs; unfold eval
    simp only [evalC, decide_eq_true_eq]; split
    · exact ev_sub (by assumption) hpx
    · exact ev_sub (by omega) he
  have hp : eval ix db (pnl f px) = if rd (db (ix.key f)).data 144 1 = 1 then pnlL (qtyOf (db (ix.key f))) (entOf (db (ix.key f))) (eval ix db px) else 0 := by
    simp only [pnl]; conv => lhs; unfold eval
    simp only [evalC, active, beq_iff_eq]; split
    · next ha => rw [if_pos (by simpa [eval] using ha), ev_md h1, hd]; rfl
    · next ha => rw [if_neg (by simpa [eval] using ha)]; rfl
  have hn : eval ix db (notional f px) = Audit.notl (db (ix.key f)) (eval ix db px) := by
    simp only [notional]; conv => lhs; unfold eval
    simp only [evalC, active, beq_iff_eq, Audit.notl, notlL]; split
    · next ha => rw [if_pos (by simpa [eval] using ha), ev_md h2]; rfl
    · next ha => rw [if_neg (by simpa [eval] using ha)]; rfl
  have hg : evalC ix db (gainSide f px) = true ↔ ((rd (db (ix.key f)).data 145 1 = 0 ∧ entOf (db (ix.key f)) ≤ eval ix db px) ∨
      (rd (db (ix.key f)).data 145 1 ≠ 0 ∧ ¬ entOf (db (ix.key f)) ≤ eval ix db px)) := by
    simp only [gainSide, long, up, evalC, entry, u64, eval, entOf, u64At]
    by_cases a : rd (db (ix.key f)).data 145 1 = 0 <;> by_cases b : rd (db (ix.key f)).data 200 8 ≤ eval ix db px <;> simp [a, b]
  have LC := leg_cases _ _ _ _ _ _ hp _ hg
  refine ⟨?_, ?_, hn, ?_⟩
  · simp only [Impl.gain]; conv => lhs; unfold eval
    exact LC.1
  · simp only [Impl.loss]; conv => lhs; unfold eval
    exact LC.2
  · simp only [req]; rw [ev_md h3, hn]; rfl

/-- the margin test, read: equity at `px` with capital `cap` covers the requirement -/
theorem covers_iff {ix : Ix} {db : Db} {f m o : Nat} {px cap : V} (L : LegRead ix db f m o px)
    (h : ∀ c ∈ fits f m o px cap, evalC ix db c = true) :
    evalC ix db (covers f m o px cap) = true ↔ lossOf (db (ix.key f)) (eval ix db px) + notl (db (ix.key f)) (eval ix db px) * u64At (db (ix.key m)) o / BPS
      ≤ eval ix db cap + gainOf (db (ix.key f)) (eval ix db px) := by
  have h4 := h (.noCarry cap (gain f px)) (by simp [fits])
  have h5 := h (.noCarry (loss f px) (req f m o px)) (by simp [fits])
  simp only [evalC, decide_eq_true_eq] at h4 h5
  simp only [covers, evalC, decide_eq_true_eq]; rw [ev_add h4, ev_add h5, L.gainE, L.lossE, L.reqE]

/-- a smaller rate is a smaller requirement (the one non-linear step: monotone product and quotient) -/
theorem req_mono (n a b : Nat) (h : a ≤ b) : n * a / BPS ≤ n * b / BPS := Nat.div_le_div_right (Nat.mul_le_mul_left n h)

end Proofs
