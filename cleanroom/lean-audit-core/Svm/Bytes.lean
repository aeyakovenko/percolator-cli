/-! Bytes: little-endian n-byte fields over `ByteArray`. Out-of-range bytes read as 0; out-of-range writes are dropped. -/
namespace Svm

/-- byte `i` (0 when out of range) -/
def bt (d : ByteArray) (i : Nat) : Nat := (d.data.getD i 0).toNat

/-- the `w`-byte little-endian field at offset `o` -/
def rd (d : ByteArray) (o : Nat) : Nat → Nat
  | 0 => 0
  | w + 1 => bt d o + 256 * rd d (o + 1) w

/-- write `v mod 256^w` as a `w`-byte little-endian field at offset `o` -/
def wr (d : ByteArray) (o : Nat) : Nat → Nat → ByteArray
  | 0, _ => d
  | w + 1, v => wr (d.set! o (.ofNat v)) (o + 1) w (v / 256)

end Svm
