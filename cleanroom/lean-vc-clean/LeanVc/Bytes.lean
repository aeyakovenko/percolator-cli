/-! Byte layer: little-endian u64 fields over `ByteArray`, read-after-write (same / disjoint), size. -/

namespace LeanVc

abbrev W : Nat := 2 ^ 64

/-- u64 little-endian read at offset `o` (out-of-range bytes read as 0). -/
def rd64 (d : ByteArray) (o : Nat) : Nat :=
  d[o]!.toNat + d[o+1]!.toNat * 2^8 + d[o+2]!.toNat * 2^16 + d[o+3]!.toNat * 2^24 +
  d[o+4]!.toNat * 2^32 + d[o+5]!.toNat * 2^40 + d[o+6]!.toNat * 2^48 + d[o+7]!.toNat * 2^56

/-- u64 little-endian write of `v mod 2^64` at offset `o` (out-of-range bytes are dropped). -/
def wr64 (d : ByteArray) (o v : Nat) : ByteArray :=
  (((((((d.set! o (.ofNat v)).set! (o+1) (.ofNat (v / 2^8))).set! (o+2) (.ofNat (v / 2^16))).set! (o+3)
    (.ofNat (v / 2^24))).set! (o+4) (.ofNat (v / 2^32))).set! (o+5) (.ofNat (v / 2^40))).set! (o+6)
    (.ofNat (v / 2^48))).set! (o+7) (.ofNat (v / 2^56))

@[simp] theorem size_wr64 (d : ByteArray) (o v : Nat) : (wr64 d o v).size = d.size := by
  simp [wr64]

theorem rd64_lt (d : ByteArray) (o : Nat) : rd64 d o < W := by
  simp only [rd64, W, Nat.reducePow]
  have := (d[o]!).toNat_lt; have := (d[o+1]!).toNat_lt; have := (d[o+2]!).toNat_lt
  have := (d[o+3]!).toNat_lt; have := (d[o+4]!).toNat_lt; have := (d[o+5]!).toNat_lt
  have := (d[o+6]!).toNat_lt; have := (d[o+7]!).toNat_lt
  omega

theorem rd64_wr64_same (d : ByteArray) (o v : Nat) (h : o + 8 ≤ d.size) :
    rd64 (wr64 d o v) o = v % W := by
  simp (disch := (try simp only [ByteArray.size_set!]); omega) only
    [rd64, wr64, ByteArray.getElem!_set!_ne, ByteArray.getElem!_set!_self, UInt8.toNat_ofNat']
  simp only [W, Nat.reducePow]
  omega

theorem rd64_wr64_disj (d : ByteArray) (o o' v : Nat) (h : o + 8 ≤ o' ∨ o' + 8 ≤ o) :
    rd64 (wr64 d o v) o' = rd64 d o' := by
  simp (disch := omega) only [rd64, wr64, ByteArray.getElem!_set!_ne]

end LeanVc
