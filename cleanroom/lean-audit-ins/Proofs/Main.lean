import Proofs.Witness
namespace Proofs
open Audit

theorem audit_complete : Audit.AllPromises :=
  ⟨fun W p => ⟨share_sum W p, genesis W p, init_pool W p, conservation W p, owner_only W p, no_double_claim W p,
    claim_no_exit W p, close_rent W p, delay W p, wd_live W p, exit W p⟩, nv⟩

end Proofs
