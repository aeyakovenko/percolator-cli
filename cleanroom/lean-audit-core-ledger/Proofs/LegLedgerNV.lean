import Proofs.LegLedger
/-! Non-vacuity: a refresh that re-caches a leg's initial margin (0 -> 10^7) on a portfolio whose ledger holds. -/
namespace Proofs
open Svm Impl Audit

set_option maxRecDepth 100000

def nW : World := fun _ => ⟨fun _ db => .ok db, fun _ _ _ h => by cases h; intro k; simp⟩
def nDb : Db := fun k =>
  if k = 1 then ⟨99, 1, bytesOf 136 [(0, 4, DEX)]⟩
  else if k = 2 then ⟨99, 1, bytesOf 464 [(0, 4, MARKET), (8, 8, 7), (16, 32, 1), (80, 8, 100000000), (128, 8, 1000),
    (136, 8, 500), (208, 8, 1000000), (224, 8, 1000000), (256, 8, 5000)]⟩
  else if k = 3 then ⟨99, 1, bytesOf 976 [(0, 4, PFL), (24, 32, 1), (88, 8, 1000000000000), (144, 1, 1), (145, 1, 1),
    (152, 8, 7), (160, 32, 2), (192, 8, 1000000), (200, 8, 5000)]⟩
  else ⟨0, 0, ByteArray.empty⟩
def nIx : Ix := ⟨99, #[1, 2, 3], #[false, false, false], #[true, true, true], bytesOf 1 [(0, 1, 10)], 50⟩

theorem n_run : coreL nW nIx nDb = .ok (applyE nIx nDb refresh.effs nDb) := by
  unfold coreL; rw [if_neg (by decide +kernel), show rd nIx.data 0 1 = 10 by decide +kernel]
  unfold run; rw [show firstFail nIx nDb refresh.checks = none by decide +kernel]; rfl

theorem n_ledger : LegLedger 99 nDb := by
  intro k hk
  by_cases h1 : k = 1
  · subst h1; have := hk.2.1; simp [nDb, size_bytesOf] at this
  by_cases h2 : k = 2
  · subst h2; have := hk.2.1; simp [nDb, size_bytesOf] at this
  by_cases h3 : k = 3
  · subst h3; decide +kernel
  · have := hk.1; unfold nDb at this; rw [if_neg h1, if_neg h2, if_neg h3] at this; exact absurd this (by decide)

theorem ledger_nv : LedgerNV :=
  ⟨nW, 99, nDb, _, 3, n_ledger, .own nIx (.refl _) rfl n_run, by unfold isPflA; decide +kernel, by decide +kernel⟩

end Proofs

namespace Proofs
open Audit
/-- the slice's ledger promises, proved -/
theorem ledger_complete : (∀ W p, LedgerTrace W p) ∧ LedgerNV := ⟨ledger_trace, ledger_nv⟩
end Proofs
