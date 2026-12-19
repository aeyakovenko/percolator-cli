import LeanVc.Ledger
/-! The insurance handlers, declared (program, not proof). Error codes as in the module. -/

namespace LeanVc
open V C

def E_SIG := 3
def E_OWNER := 4
def E_ACCDATA := 5
def E_OVERFLOW := 6
def E_MAGIC := 7
def E_PARAMS := 8
def E_ALIAS := 9
def E_FUNDS := 10
def E_NONZERO := 11
def E_POOLMM := 12
def E_OWNERMM := 13
def E_MKTMM := 14

@[vc_unfold] def ne (a b : V) : C := .not (.eq a b)

/-! Deposit (op 1). Accounts: 0 pool (W), 1 receipt (W), 2 owner (S), 3 market. Data [1, amount u64 (, minShares u64)]. -/
namespace Dep
@[vc_leaf] def amount := arg 1
@[vc_leaf] def S := fld 0 16                       -- pool total shares
@[vc_leaf] def nav := fld 3 400                    -- market's NAV field
@[vc_branch] def first : C := .eq S (lit 0)          -- first deposit
@[vc_branch] def fresh : C := .eq (fld 1 0) (lit 0)  -- receipt not initialised (zero magic)
@[vc_unfold] def minted := V.ite first (sub amount (lit 1000)) (mulDiv amount S nav)
@[vc_unfold] def newTot := V.ite first (add nav amount) (add S minted)
@[vc_unfold] def old := V.ite fresh (lit 0) (fld 1 8)
@[vc_unfold] def newSh := add old minted
end Dep
open Dep in
@[vc_unfold] def deposit : H where
  checks :=
    [ (distinct 0 1, E_ALIAS), (distinct 0 3, E_ALIAS), (distinct 1 3, E_ALIAS), (signer 2, E_SIG)
    , (owned 0, E_OWNER), (lenGe 0 168, E_ACCDATA), (.eq (fld 0 0) (lit POOL), E_MAGIC)
    , (ne amount (lit 0), E_PARAMS), (.eq (fld 0 24) (key 3), E_MKTMM)
    , (owned 1, E_OWNER), (lenEq 1 136, E_ACCDATA)
    , (.when first (.le (lit 1001) amount), E_PARAMS), (.when first (noCarry nav amount), E_OVERFLOW)
    , (.when (.not first) (ne nav (lit 0)), 508), (.when (.not first) (mdFits amount S nav), E_OVERFLOW)
    , (.when (.not first) (ne minted (lit 0)), E_PARAMS), (.when (.not first) (noCarry S minted), E_OVERFLOW)
    , (.le (arg 9) minted, 510)
    , (.when fresh (signer 1), E_SIG)
    , (.when (.not fresh) (.eq (fld 1 0) (lit RECPT)), E_MAGIC)
    , (.when (.not fresh) (.eq (fld 1 16) (key 0)), E_POOLMM)
    , (.when (.not fresh) (.eq (fld 1 24) (key 2)), E_OWNERMM)
    , (noCarry old minted, E_OVERFLOW) ]
  writes :=
    [ (0, 16, newTot), (1, 8, newSh), (1, 0, lit RECPT), (1, 16, key 0), (1, 24, key 2)
    , (1, 88, V.ite fresh (lit 0) (fld 1 88)) ]

/-! Withdraw (op 2), share side. Accounts: 0 pool (W), 1 receipt (W), 2 owner (S). Data [2, burn u64]. -/
namespace Wd
@[vc_leaf] def burn := arg 1
@[vc_leaf] def v := fld 1 8
@[vc_leaf] def S := fld 0 16
end Wd
open Wd in
@[vc_unfold] def withdraw : H where
  checks :=
    [ (distinct 0 1, E_ALIAS), (signer 2, E_SIG)
    , (owned 0, E_OWNER), (lenGe 0 168, E_ACCDATA), (.eq (fld 0 0) (lit POOL), E_MAGIC)
    , (owned 1, E_OWNER), (lenEq 1 136, E_ACCDATA), (.eq (fld 1 0) (lit RECPT), E_MAGIC)
    , (.eq (fld 1 16) (key 0), E_POOLMM), (.eq (fld 1 24) (key 2), E_OWNERMM)
    , (ne burn (lit 0), E_PARAMS), (.le v S, E_NONZERO), (noBorrow v burn, E_FUNDS), (ne S (lit 0), E_NONZERO) ]
  writes := [ (0, 16, sub S burn), (1, 8, sub v burn) ]

/-! RequestWithdraw (op 4), share side: queue an exit. Accounts: 0 pool, 1 receipt (W), 2 owner (S), 3 market, 4 clock.
Data [4, shares u64]. Writes only the receipt's queue fields. -/
namespace Rq
@[vc_leaf] def shares := arg 1
@[vc_leaf] def delay := fld 0 152
@[vc_leaf] def S := fld 0 16
@[vc_leaf] def nav := fld 3 400
@[vc_leaf] def slot := fld 4 0
end Rq
open Rq in
@[vc_unfold] def request : H where
  checks :=
    [ (distinct 0 1, E_ALIAS), (signer 2, E_SIG)
    , (owned 0, E_OWNER), (lenGe 0 168, E_ACCDATA), (.eq (fld 0 0) (lit POOL), E_MAGIC)
    , (owned 1, E_OWNER), (lenEq 1 136, E_ACCDATA), (.eq (fld 1 0) (lit RECPT), E_MAGIC)
    , (.eq (fld 1 16) (key 0), E_POOLMM), (.eq (fld 1 24) (key 2), E_OWNERMM)
    , (ne shares (lit 0), E_PARAMS), (ne delay (lit 0), E_PARAMS), (.eq (fld 0 24) (key 3), E_MKTMM)
    , (ne S (lit 0), E_NONZERO), (.le shares (fld 1 8), E_FUNDS), (.eq (fld 1 88) (lit 0), 16)
    , (mdFits shares nav S, E_OVERFLOW), (noCarry slot delay, E_OVERFLOW) ]
  writes := [ (1, 88, shares), (1, 112, slot), (1, 96, add slot delay), (1, 120, mulDiv shares nav S) ]

end LeanVc
