import LeanSVM.Verify.CryptoPda
import LeanSVM.Verify.Cpi
open LeanSVM LeanSVM.Verify
def mProg : Pubkey := ⟨0xc7f6211cb5cbbcf5, 0x3269941a2b99425d, 0x321fac6e9c962f78, 0xc10e6c9a235c15c6⟩
def mDex : Pubkey := ⟨0x3390c0919edd2962, 0xad28aea70b0a691, 0x39b4b904870be26f, 0x290c4dc959022793⟩
#eval Id.run do
  for i in [0:256] do
    let b : UInt8 := (255 - i).toUInt8
    let k := createProgramAddress (pda3SeedsBytes 0x746c7664 mDex b) mProg
    if ed25519IsOffCurve k then return s!"bump {b} vault ⟨{k.w0}, {k.w1}, {k.w2}, {k.w3}⟩"
  return "none"
