import Audit.Core
import Impl.Refresh
/-! PROPOSED (for antt-show to place): THE PORTFOLIO HEADER LEDGER. A portfolio's header caches the sums of its 8 legs'
maintenance margin (@96 = Σ leg cachedMm @72), initial margin (@104 = Σ cachedIm @80) and locked maintenance
(@16 = Σ leg lockedMm @96), on every trace of the slice's instructions and every other program's. -/
namespace Audit
open Svm Impl

def legSum (a : Acct) (o : Nat) : Nat := ((List.range 8).map fun j => rd a.data (144 + 104 * j + o) 8).sum
def LegLedger (p : Key) (db : Db) : Prop := ∀ k, isPflA p (db k) →
  u64At (db k) 96 = legSum (db k) 72 ∧ u64At (db k) 104 = legSum (db k) 80 ∧ u64At (db k) 16 = legSum (db k) 96
def LedgerTrace (W : World) (p : Key) : Prop := ∀ db post, LegLedger p db → Reach W p (coreL W) db post → LegLedger p post
/-- non-vacuity: a step that moves a portfolio's cached initial margin -/
def LedgerNV : Prop := ∃ W p db post k, LegLedger p db ∧ Reach W p (coreL W) db post ∧ isPflA p (db k) ∧
  u64At (post k) 104 ≠ u64At (db k) 104

end Audit
