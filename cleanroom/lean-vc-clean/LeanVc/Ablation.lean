import LeanVc.Promise
/-! ABLATIONS (checked): what the exactness rule and the branch split buy. Not part of the promise. -/
namespace LeanVc

-- the VC tactic minus the exactness rule (`wsub_exact` dropped; everything else identical)
set_option hygiene false in
macro "ledger_vc_nofix" : tactic => `(tactic| (
  simp [Ok, LedgerVC, rdPost, lastW, evalC, eval, vc_unfold, *] at ok ⊢ <;>
  simp [vc_leaf, vc_branch, evalC, eval, POOL, RECPT, W] at * <;>
  (try simp (disch := vc_disch) [ok]) <;> (try split) <;> omega))

-- A1. withdraw: without the rule omega is stuck on `(v + (2^64 - burn)) % 2^64` (it does not know v < 2^64) ...
example (e : Env) (ok : Ok e withdraw.checks) : LedgerVC withdraw e 1 0 := by
  fail_if_success ledger_vc_nofix
  ledger_vc

-- A1'. ... unless the u64 bounds of the two subtracted-from field reads are supplied by hand (the unwrapping line)
theorem withdraw_keeps_nofix : Keeps withdraw := keeps_of_decl withdraw 1 0 (by decide) (by decide) fun e ok => by
  have := rd64_lt' (e.acct 1).data 8; have := rd64_lt' (e.acct 0).data 16; ledger_vc_nofix

-- A2. deposit, all four branch arms: the rule is not needed. Every add carries its own no-carry guard, `amount - 1000`
-- becomes `(amount + (2^64 - 1000)) % 2^64` with a literal (simp folds it), and omega reads `% 2^64` natively.
theorem deposit_keeps_nofix : Keeps deposit := keeps_of_decl deposit 1 0 (by decide) (by decide) fun e ok => by
  cases h1 : evalC e Dep.first <;> cases h2 : evalC e Dep.fresh <;> ledger_vc_nofix

-- A3. deposit needs the branch split (omega does not case on `if`)
example (e : Env) (ok : Ok e deposit.checks) : LedgerVC deposit e 1 0 := by
  fail_if_success ledger_vc
  cases h1 : evalC e Dep.first <;> cases h2 : evalC e Dep.fresh <;> ledger_vc

end LeanVc
