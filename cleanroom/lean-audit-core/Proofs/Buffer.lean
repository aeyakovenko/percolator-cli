import Proofs.Run
/-! (f) The margin buffer: floors of products across two prices (the non-linear test). -/
namespace Proofs
open Svm Impl Audit

/-- a floor of a sum is at most the floors plus one -/
theorem fl_split (x y d : Nat) (hd : 0 < d) : (x + y) / d ≤ x / d + y / d + 1 := by
  have h1 := Nat.div_add_mod x d; have h2 := Nat.div_add_mod y d
  have m1 := Nat.mod_lt x hd; have m2 := Nat.mod_lt y hd
  apply Nat.le_of_lt_succ; apply (Nat.div_lt_iff_lt_mul hd).2
  have : (x / d + y / d + 1 + 1) * d = x / d * d + y / d * d + 2 * d := by grind
  grind

/-- floors of a split product add down -/
theorem fl_add2 (x y d : Nat) : x / d + y / d ≤ (x + y) / d := by
  rcases Nat.eq_zero_or_pos d with rfl | hd
  · simp
  · exact (Nat.le_div_iff_mul_le hd).2 (by rw [Nat.add_mul]; exact Nat.add_le_add (Nat.div_mul_le_self _ _) (Nat.div_mul_le_self _ _))

/-- the long leg's PnL moves by at most the move's PnL plus one between p1 and a lower p2 -/
theorem long_move (q e p1 p2 : Nat) (h : p2 ≤ p1) :
    gainL 1 0 q e p1 + lossL 1 0 q e p2 ≤ gainL 1 0 q e p2 + lossL 1 0 q e p1 + q * (p1 - p2) / SCALE + 1 := by
  have S0 : 0 < SCALE := by decide
  simp only [gainL, lossL, pnlL]
  by_cases a : e ≤ p2
  · have b : e ≤ p1 := by omega
    simp only [a, b, true_and, and_true, if_true, true_or, not_true, and_false, if_false, Nat.add_zero]
    have := fl_split (q * (p2 - e)) (q * (p1 - p2)) SCALE S0
    rw [← Nat.mul_add, show p2 - e + (p1 - p2) = p1 - e by omega] at this; omega
  · by_cases b : e ≤ p1
    · simp only [a, b, true_and, and_true, if_true, true_or, not_true, and_false, if_false, false_and, false_or, not_false_eq_true]
      have := fl_add2 (q * (p1 - e)) (q * (e - p2)) SCALE
      rw [← Nat.mul_add, show p1 - e + (e - p2) = p1 - p2 by omega] at this; simp; omega
    · simp only [a, b, true_and, and_true, if_false, false_and, false_or, not_false_eq_true, if_true, ne_eq]
      have := fl_split (q * (e - p1)) (q * (p1 - p2)) SCALE S0
      rw [← Nat.mul_add, show e - p1 + (p1 - p2) = e - p2 by omega] at this; simp; omega

theorem margin_buffer : MarginBuffer := by
  intro a m p1 p2 ha hl h hr hb hc
  have ha' : rd a.data 144 1 = 1 := ha
  simp only [Covers, gainOf, lossOf, notl, notlL, ha', hl, if_true] at hc hb ⊢
  have mv := long_move (qtyOf a) (entOf a) p1 p2 h
  -- the maintenance requirement at the lower price is at most the one at p1 (monotone products and quotients)
  have mono : qtyOf a * p2 / SCALE * u64At m 136 / BPS ≤ qtyOf a * p1 / SCALE * u64At m 136 / BPS :=
    Nat.div_le_div_right (Nat.mul_le_mul_right _ (Nat.div_le_div_right (Nat.mul_le_mul_left _ h)))
  omega

end Proofs
