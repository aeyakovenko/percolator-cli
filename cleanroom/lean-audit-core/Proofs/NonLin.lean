/-! THE NON-LINEAR SHAPES our AnTT Core proofs use (perc-showcase src: CloseFwd, CoreRed, CoreRefresh, Showcase/PnlStep,
PnlInv), each in Lean core (no Mathlib). The tactic that closes it is noted per lemma. -/
namespace Proofs.NL

/-- ceiling mulDiv as Core's `mdc` -/
def mdc (a b d : Nat) : Nat := if a * b % d = 0 then a * b / d else a * b / d + 1

-- md-le (CloseFwd): `Nat.div_le_of_le_mul` + monotone product (core Nat lemmas). 1 line.
theorem md_le (a b d : Nat) (h : a ≤ d) : a * b / d ≤ b :=
  Nat.div_le_of_le_mul (Nat.mul_le_mul_right b h)

-- md-lt (CloseFwd): `Nat.div_lt_iff_lt_mul` + strict monotone product. 2 lines.
theorem md_lt (a b d : Nat) (h : a < d) (hb : 0 < b) : a * b / d < b :=
  (Nat.div_lt_iff_lt_mul (by omega)).2 (by rw [Nat.mul_comm b d]; exact Nat.mul_lt_mul_of_pos_right h hb)

-- fl-le (PnlStep): monotone product then monotone quotient. 1 line.
theorem fl_le (a b n d : Nat) (h : a ≤ b) : a * n / d ≤ b * n / d := Nat.div_le_div_right (Nat.mul_le_mul_right n h)

-- fl-add (PnlStep): floors add down: `Nat.add_mul_div_le`-style via the division algorithm. 3 lines.
theorem fl_add (a b n d : Nat) : a * n / d + b * n / d ≤ (a + b) * n / d := by
  rcases Nat.eq_zero_or_pos d with rfl | hd
  · simp
  · exact (Nat.le_div_iff_mul_le hd).2 (by rw [Nat.add_mul, Nat.add_mul]; exact Nat.add_le_add (Nat.div_mul_le_self _ _) (Nat.div_mul_le_self _ _))

-- ri-res (PnlInv): tp * min(rp, tp) / tp <= rp. 2 lines.
theorem ri_res (rp tp : Nat) : tp * min rp tp / tp ≤ rp := by
  rcases Nat.eq_zero_or_pos tp with rfl | h
  · simp
  · rw [Nat.mul_div_cancel_left _ h]; exact Nat.min_le_left _ _

-- mod-self (CloseFwd): core simp lemma. 1 line.
theorem mod_self (n r : Nat) : n * r % n = 0 := Nat.mul_mod_right n r

-- dust-room (CloseFwd): a * b < c with 0 < a gives b <= c - a. Write a = a' + 1, b = b' + 1; `grind` normalizes the
-- product (ring) and closes the linear rest with a' * b' as an atom. 4 lines.
theorem dust_room (a b c : Nat) (ha : 0 < a) (h1 : a ≤ c) (h2 : a * b < c) : b ≤ c - a := by
  rcases Nat.eq_zero_or_pos b with rfl | hb
  · omega
  · obtain ⟨a', rfl⟩ : ∃ a', a = a' + 1 := ⟨a - 1, by omega⟩
    obtain ⟨b', rfl⟩ : ∃ b', b = b' + 1 := ⟨b - 1, by omega⟩
    grind

-- nt-le (CoreRefresh): monotone product under a bound. 1 line.
theorem nt_le (a b m NT : Nat) (h : a ≤ b) (h2 : b * m ≤ NT) : a * m ≤ NT := Nat.le_trans (Nat.mul_le_mul_right m h) h2

-- mul-shift (CoreRed): x <= oi gives x (oi + a) <= (x + a) oi: the one monotone product a x <= a oi as a hint, then
-- `grind` (ring normalization + linear arithmetic; `omega` cannot normalize products). 1 line.
theorem mul_shift (x a oi : Nat) (h : x ≤ oi) : x * (oi + a) ≤ (x + a) * oi := by
  have := Nat.mul_le_mul_left a h; grind

-- floor-room (CoreRed): oi + rl - r <= rl * oi / r. Via le_div_iff and a product bound. 5 lines.
theorem floor_room (oi r rl : Nat) (hr : 0 < r) (h1 : oi ≤ r) (h2 : rl ≤ r) : oi + rl - r ≤ rl * oi / r := by
  apply (Nat.le_div_iff_mul_le hr).2
  by_cases h : oi + rl ≤ r
  · rw [show oi + rl - r = 0 by omega]; simp
  · -- r = u + v + t with oi = v + t, rl = u + t: then t r <= (u + t)(v + t) by ring normalization (grind)
    obtain ⟨u, v, t, rfl, rfl, rfl⟩ : ∃ u v t, r = u + v + t ∧ oi = v + t ∧ rl = u + t :=
      ⟨r - oi, r - rl, oi + rl - r, by omega, by omega, by omega⟩
    rw [show v + t + (u + t) - (u + v + t) = t by omega]; grind

-- ceil-room (CoreRed): mdc q r oi <= r - oi + q for q <= oi <= r.
theorem ceil_room (oi r q : Nat) (ho : 0 < oi) (h1 : q ≤ oi) (h2 : oi ≤ r) : mdc q r oi ≤ r - oi + q := by
  have m : q * r ≤ (r - oi + q) * oi := by
    have := mul_shift q (r - oi) oi h1
    rwa [show oi + (r - oi) = r by omega, show q + (r - oi) = r - oi + q by omega] at this
  unfold mdc; split
  · exact Nat.div_le_of_le_mul (by grind)
  · next hne =>
    have lt : q * r < (r - oi + q) * oi := Nat.lt_of_le_of_ne m fun e => hne (by rw [e]; exact Nat.mul_mod_left _ _)
    exact Nat.succ_le_of_lt ((Nat.div_lt_iff_lt_mul ho).2 lt)

-- the u64 bound for a share of a u64 (InsPromisesD.md-lt): a <= s, 0 < s, b < U gives a * b / s < U. 2 lines.
theorem md_u64 (a b s U : Nat) (h : a ≤ s) (_hs : 0 < s) (hb : b < U) : a * b / s < U :=
  Nat.lt_of_le_of_lt (md_le a b s h) hb

end Proofs.NL
