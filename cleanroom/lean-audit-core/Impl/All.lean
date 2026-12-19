import Impl.Refresh
/-! THE WHOLE SLICE'S ENTRY: RefreshLeg (op 10, FAITHFUL, lean-vc's Impl/Refresh) and `core`'s ops (deposit 1 TOY,
oracle 4 TOY, withdraw collateral 7 FAITHFUL, liquidate 12 TOY, trade 23 TOY). -/
namespace Impl
open Svm

def coreAll (Wd : World) (ix : Ix) (db : Db) : Except Nat Db :=
  if ix.data.size < 1 then .error E_IXDATA else
  if rd ix.data 0 1 = 10 then run Wd refresh ix db else core Wd ix db

end Impl
