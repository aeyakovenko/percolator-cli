import LeanVc.VC
import LeanVc.Ins
/-! THE PROMISE, per handler: each step is the generic VC theorem + the generic VC tactic. -/
namespace LeanVc

theorem withdraw_keeps : Keeps withdraw := keeps_of_decl withdraw 1 0 (by decide) (by decide) fun e ok => by
  ledger_vc

theorem request_keeps : Keeps request := keeps_of_decl request 1 0 (by decide) (by decide) fun e ok => by
  ledger_vc

theorem deposit_keeps : Keeps deposit := keeps_of_decl deposit 1 0 (by decide) (by decide) fun e ok => by
  cases h1 : evalC e Dep.first <;> cases h2 : evalC e Dep.fresh <;> ledger_vc

end LeanVc

namespace LeanVc
/-! THE TRACE: every sequence of successful deposit / withdraw / request runs by the program keeps the ledger. -/
inductive Op | dep | wd | rq
def Op.h : Op → H | .dep => deposit | .wd => withdraw | .rq => request
inductive Reach (prog : Key) : Db → Db → Prop
  | refl (db) : Reach prog db db
  | step {db db' db''} (o : Op) (ix : Ix) : ix.prog = prog → run o.h ⟨ix, db⟩ = .ok db' → Reach prog db' db'' → Reach prog db db''

theorem ledger_trace {prog : Key} {db db' : Db} (r : Reach prog db db') : Ledger prog db → Ledger prog db' := by
  induction r with
  | refl => exact id
  | step o ix hp hr _ ih =>
    cases o
    · exact fun L => ih (deposit_keeps _ _ _ hp hr L)
    · exact fun L => ih (withdraw_keeps _ _ _ hp hr L)
    · exact fun L => ih (request_keeps _ _ _ hp hr L)
end LeanVc
