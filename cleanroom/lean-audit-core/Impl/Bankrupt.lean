import Impl.All
/-! THE BANKRUPT SETTLE (FAITHFUL STAGE: percolator-antt CoreRefresh.settleVG with allowBankrupt = true, the
`writeOffShortfall` path), packaged as its own instruction (op 112, not shipped: in Core it is the first stage of a
liquidation; the eligibility test and the close stages are not ported). On the found leg (Rf.legIdx) of a losing leg:
the loss burns positive PnL, then free capital, then the leg's lock (Rf.c127 / c130 / c133); the shortfall left (Rf.c134)
is covered by the market's bad-debt buffer up to its balance (bc), the rest is written off (never paid to anyone: a
winner is paid only out of the realized pool or fronted insurance); capital debited plus bc repay fronted insurance
first, the rest goes to the realized pool. Accounts 0 dex (W), 1 mkt (W), 2 pfl (W). Dex: totalBuffer @128; market:
buffer @400, cumBadDebt @456. -/
namespace Impl.Bk
open Svm V C Rf

def M_buffer := 400
def M_cumBadDebt := 456
def D_totalBuffer := 128
def sf := c134
def bc := mn sf (u64 1 M_buffer)
def cr := add c135 bc
def rep := mn cr (u64 1 M_insFronted)
def toR := sub cr rep
/-- the found leg's field `o` set to `v` (no probe path) -/
def legSet (o w : Nat) (v : V) : List E :=
  (List.range 8).map fun j => E.put 2 (legOff j o) w (.ite (sel j) v (fld 2 (legOff j o) w))
end Bk
open Svm V C Rf Bk

def settleB : H where
  checks :=
    [ (nAccsGe 3, E_KEYS), (nodup 3, E_ALIAS), (writable 0, E_ACCDATA), (writable 1, E_ACCDATA), (writable 2, E_ACCDATA)
    , (owned 0, E_OWNER), (.eq (dlen 0) (lit 136), E_ACCDATA), (magic 0 DEX, E_MAGIC)
    , (owned 1, E_OWNER), (.eq (dlen 1) (lit 464), E_ACCDATA), (magic 1 MARKET, E_MAGIC)
    , (owned 2, E_OWNER), (.eq (dlen 2) (lit 976), E_ACCDATA), (magic 2 PFL, E_MAGIC)
    , (hasOne 1 M_dex 0, E_DEXMM), (hasOne 2 24 0, E_DEXMM)
    , (lt legIdx (lit 8), 125)
    , ((List.range 8).foldr (fun j r => C.and (wh (sel j) (hasOne 2 (legOff j 16) 1)) r) (.eq (lit 0) (lit 0)), E_MKTMM)
    , (lossC, E_HEALTHY)
    , (.le c127 tpp, E_OVERFLOW), (.le c133 (u64 2 F_lockedMm), E_OVERFLOW)
    , (noCarry c135 bc, E_OVERFLOW)
    , (.le bc (u64 0 D_totalBuffer), E_OVERFLOW), (.le c135 (u64 0 D_totalCapital), E_OVERFLOW)
    , (noCarry (u64 1 M_insurance) rep, E_OVERFLOW), (noCarry (u64 0 D_totalInsurance) rep, E_OVERFLOW)
    , (noCarry (u64 1 M_realizedPool) toR, E_OVERFLOW), (noCarry (u64 0 D_totalResidual) toR, E_OVERFLOW) ]
  effs :=
    [ .put 1 M_totalPosPnl 8 (sub tpp c127), .put 1 M_insFronted 8 (sub (u64 1 M_insFronted) rep)
    , .put 1 M_insurance 8 (add (u64 1 M_insurance) rep), .put 1 M_realizedPool 8 (add (u64 1 M_realizedPool) toR)
    , .put 1 M_buffer 8 (sub (u64 1 M_buffer) bc), .put 1 M_cumBadDebt 8 (add (u64 1 M_cumBadDebt) bc)
    , .put 1 M_cumRepaid 8 (add (u64 1 M_cumRepaid) rep)
    , .put 0 D_totalCapital 8 (sub (u64 0 D_totalCapital) c135), .put 0 D_totalInsurance 8 (add (u64 0 D_totalInsurance) rep)
    , .put 0 D_totalResidual 8 (add (u64 0 D_totalResidual) toR), .put 0 D_totalBuffer 8 (sub (u64 0 D_totalBuffer) bc)
    , .put 2 F_cap 8 (sub (u64 2 F_cap) c130), .put 2 F_lockedMm 8 (sub (u64 2 F_lockedMm) c133) ] ++
    legSet 64 8 (sub pp c127) ++ legSet 96 8 (sub (leg 96 8) c133) ++ legSet 56 8 ks

/-- the slice plus the bankrupt settle (op 112) -/
def coreAll2 (Wd : World) (ix : Ix) (db : Db) : Except Nat Db :=
  if ix.data.size < 1 then .error E_IXDATA else
  if rd ix.data 0 1 = 112 then run Wd settleB ix db else coreAll Wd ix db

end Impl
