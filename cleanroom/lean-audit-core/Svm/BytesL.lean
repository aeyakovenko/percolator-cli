import Svm.Bytes
/-! Byte lemmas (generic, not audited). -/
namespace Svm

theorem bt_set (d : ByteArray) (i j : Nat) (v : UInt8) :
    bt (d.set! i v) j = if i = j ∧ i < d.size then v.toNat else bt d j := by
  unfold bt
  show ((d.data.setIfInBounds i v).getD j 0).toNat = _
  have hs : d.size = d.data.size := rfl
  rw [hs, Array.getD_eq_getD_getElem?, Array.getElem?_setIfInBounds, Array.getD_eq_getD_getElem?]
  by_cases h : i = j
  · subst h; by_cases h2 : i < d.data.size
    · have h3 : i < d.size := h2; simp [h3]
    · have h3 : ¬ i < d.size := h2; simp [h3]
  · simp [h]

@[simp] theorem size_wr : ∀ (w : Nat) (d : ByteArray) (o v : Nat), (wr d o w v).size = d.size
  | 0, _, _, _ => rfl
  | w + 1, d, o, v => by simp [wr, size_wr w]

theorem bt_lt (d : ByteArray) (i : Nat) : bt d i < 256 := (d.data.getD i 0).toNat_lt

theorem rd_lt : ∀ (w : Nat) (d : ByteArray) (o : Nat), rd d o w < 256 ^ w
  | 0, _, _ => by simp [rd]
  | w + 1, d, o => by
    have := bt_lt d o; have := rd_lt w d (o + 1); simp only [rd, Nat.pow_succ]; omega

theorem bt_wr_out : ∀ (w : Nat) (d : ByteArray) (o v j : Nat), (j < o ∨ o + w ≤ j) → bt (wr d o w v) j = bt d j
  | 0, _, _, _, _, _ => rfl
  | w + 1, d, o, v, j, h => by
    simp only [wr]; rw [bt_wr_out w _ (o + 1) _ j (by omega), bt_set]
    have : ¬ (o = j ∧ o < d.size) := fun ⟨e, _⟩ => by omega
    simp [this]

theorem rd_congr : ∀ (w : Nat) (d d' : ByteArray) (o : Nat), (∀ j, o ≤ j → j < o + w → bt d j = bt d' j) →
    rd d o w = rd d' o w
  | 0, _, _, _, _ => rfl
  | w + 1, d, d', o, h => by
    simp only [rd]; rw [h o (by omega) (by omega), rd_congr w d d' (o + 1) (fun j a b => h j (by omega) (by omega))]

theorem rd_wr_disj (d : ByteArray) (o w v o' w' : Nat) (h : o + w ≤ o' ∨ o' + w' ≤ o) :
    rd (wr d o w v) o' w' = rd d o' w' :=
  rd_congr w' _ _ o' fun j a b => bt_wr_out w d o v j (by omega)

theorem rd_wr_same : ∀ (w : Nat) (d : ByteArray) (o v : Nat), o + w ≤ d.size → rd (wr d o w v) o w = v % 256 ^ w
  | 0, _, _, v, _ => by simp [rd, Nat.mod_one]
  | w + 1, d, o, v, h => by
    simp only [wr, rd]
    rw [bt_wr_out w _ (o + 1) _ o (by omega), bt_set, rd_wr_same w _ (o + 1) _ (by simp; omega)]
    simp only [show o < d.size by omega, and_self, ite_true, UInt8.toNat_ofNat', Nat.reducePow]
    rw [Nat.pow_succ, Nat.mul_comm (256 ^ w) 256, Nat.mod_mul]

end Svm
