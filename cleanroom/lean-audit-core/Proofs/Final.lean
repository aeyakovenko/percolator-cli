import Proofs.Witness
import Proofs.All
import Proofs.RfSolv
import Proofs.RfWitness
import Proofs.CapLock
import Proofs.CapLockWitness
import Proofs.BkWitness
import Proofs.LegLedgerNV
/-! The whole audit, proved. -/
namespace Proofs
open Audit

theorem audit_complete : AuditAll3 := ⟨⟨audit_core, ledger_all, withdraw_trace⟩, solv_trace, capL_trace, bk_nv, ledger_nv, rf_nv, capL_nv⟩

end Proofs
