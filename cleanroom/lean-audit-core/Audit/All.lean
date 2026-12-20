import Audit.Ledger
import Impl.All
import Impl.Bankrupt
/-! THE HEADER LEDGER ACROSS THE WHOLE SLICE, and op 7's initial margin with the ledger DISCHARGED: from a state where
every portfolio's header sums its legs, after any trace of the slice's instructions (refresh included) and of other
programs, a passing collateral withdrawal leaves the open legs' IM at the current marks within capital + lock. -/
namespace Audit
open Svm Impl

def LedgerTraceAll (W : World) (p : Key) : Prop := ∀ db post, LegLedger p db → Reach W p (coreAll W) db post → LegLedger p post
def WithdrawSafeTrace (W : World) (p : Key) : Prop := ∀ db0 db post ix, LegLedger p db0 → Reach W p (coreAll W) db0 db →
  ix.prog = p → coreAll W ix db = .ok post → opOf ix = 7 →
  imReq post (post (ix.key 1)) ≤ capOf (post (ix.key 1)) + u64At (post (ix.key 1)) 16

/-! (s) SYSTEM SOLVENCY = BUCKET SOLVENCY, "the program never owes more than it holds" (Core's liability model: a
winner's PnL is paid only out of the realized pool or fronted insurance, so the liabilities are the Dex's buckets): every
Dex's vault balance covers capital + insurance + residual + bad-debt buffer, on every trace of the whole slice and of
other programs. NOT a bound on a winner's haircut (deferred, a separate user promise). -/
def SystemSolvent (p : Key) (db : Db) : Prop := ∀ d, isDexA p (db d) →
  u64At (db d) 96 + u64At (db d) 104 + u64At (db d) 112 + u64At (db d) 128 ≤ u64At (db d) 88
def SolvencyTrace (W : World) (p : Key) : Prop := ∀ db post, SystemSolvent p db → Reach W p (coreAll2 W) db post → SystemSolvent p post
/-- non-vacuity, the bankrupt branch: a settle whose shortfall exceeds the buffer (part of the loss written off) keeps the
system solvent -/
def BankruptNV : Prop := ∃ W p ix db post, ix.prog = p ∧ coreAll2 W ix db = .ok post ∧ opOf ix = 112 ∧ SystemSolvent p db ∧
  SystemSolvent p post ∧ u64At (post (ix.key 0)) 128 = 0 ∧ u64At (db (ix.key 0)) 128 < u64At (post (ix.key 0)) 112
/-- "USERS ARE COVERED" over the faithful parts: every Dex's totalCapital covers its portfolios' capital + locked margin
on every trace of the slice with RefreshLeg and the bankrupt settle (with SystemSolvent: the vault covers it) -/
def CapLockTrace (W : World) (p : Key) : Prop := ∀ db post, CapLockLedger p db → Reach W p (coreAll2 W) db post → CapLockLedger p post

/-- non-vacuity: a RefreshLeg run on a ledger-holding state that debits a loser's capital from totalCapital and moves
capital into the lock keeps the ledger -/
def CapLockNV : Prop := ∃ W p ix db post, ix.prog = p ∧ coreAll2 W ix db = .ok post ∧ opOf ix = 10 ∧ CapLockLedger p db ∧
  CapLockLedger p post ∧ u64At (db (ix.key 2)) 16 < u64At (post (ix.key 2)) 16 ∧ u64At (post (ix.key 0)) 96 < u64At (db (ix.key 0)) 96

/-- non-vacuity, RefreshLeg moving the buckets: a settle that repays fronting (insurance up) and one that fronts a
winner (insurance down), each keeping the system solvent -/
def RefreshNV : Prop :=
  (∃ W p ix db post, ix.prog = p ∧ coreAll2 W ix db = .ok post ∧ opOf ix = 10 ∧ SystemSolvent p db ∧ SystemSolvent p post ∧
    u64At (db (ix.key 0)) 104 < u64At (post (ix.key 0)) 104) ∧
  (∃ W p ix db post, ix.prog = p ∧ coreAll2 W ix db = .ok post ∧ opOf ix = 10 ∧ SystemSolvent p db ∧ SystemSolvent p post ∧
    u64At (post (ix.key 0)) 104 < u64At (db (ix.key 0)) 104)

/-- THE WHOLE AUDIT: the `core` promises, the toy withdraw, the margin buffer, the witnesses, the solvency break, and over
the whole slice the header ledger and op 7's IM with the ledger discharged -/
def AuditAll2 : Prop := AuditAll ∧ (∀ W p, LedgerTraceAll W p) ∧ (∀ W p, WithdrawSafeTrace W p)

/-- ... plus SYSTEM SOLVENCY on every trace with the bankrupt settle, and the ledger's and the bankrupt branch's witnesses, RefreshLeg moving the buckets,
and the capital + lock ledger on every trace -/
def AuditAll3 : Prop := AuditAll2 ∧ (∀ W p, SolvencyTrace W p) ∧ (∀ W p, CapLockTrace W p) ∧ BankruptNV ∧ LedgerNV ∧ RefreshNV ∧ CapLockNV

end Audit
