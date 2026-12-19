import Impl.Core
/-! CORE OP 10 RefreshLeg, all 8 leg slots (clean room, from percolator-antt `Prog/Core/Refresh.antt`, `Kernel.antt`
`settleLeg` / `syncLeg`, `Life.antt` `findLeg` / `freeLegIfEmpty`, `Common.antt` layouts). Accounts: 0 dex (W),
1 mkt (W), 2 pfl (W). Data [10, optFlag u8?]: 0 settles the market's leg (no bankruptcy) and frees it if empty;
2 is the bankrupt probe. The shipped kernel runs sequentially over locals; here every intermediate is a named value
over the pre-state, every field gets its final value, and the found leg slot is an index (`legIdx`) that selects the
slot's reads and guards its writes. Portfolio header: lockedMm @16, cap @88, mm @96, im @104; leg j at 144 + 104 j:
active u8 @0, side u8 @1 (0 flat, 1 long, 2 short), bankruptMark u8 @2, postOracle u8 @3, marketId @8, market @16,
rawBasis @48, entryK @56, posPnl @64, cachedMm @72, cachedIm @80, lastRefreshSlot @88, lockedMm @96. -/
namespace Impl.Rf
open Svm V C

def UM := 18446744073709551615
def PK := 10000000000
def M_status := 4
def M_maxFrontBps := 6
def M_marketId := 8
def M_dex := 16
def M_markPrice := 80
def M_lastOracleSlot := 88
def M_imBps := 128
def M_mmBps := 136
def M_realizedPool := 176
def M_insurance := 184
def M_totalPosPnl := 192
def M_oiLong := 208
def M_oiShort := 216
def M_rawBasisLong := 224
def M_rawBasisShort := 232
def M_kLong := 256
def M_kShort := 264
def M_minMm := 296
def M_insFronted := 360
def M_cumFronted := 440
def M_cumRepaid := 448
def D_totalCapital := 96
def D_totalInsurance := 104
def D_totalResidual := 112
def F_lockedMm := 16
def F_cap := 88
def F_mm := 96
def F_im := 104

def legOff (j o : Nat) : Nat := 144 + 104 * j + o
def mn (a b : V) := V.ite (lt a b) a b
def pos (a : V) := lt (lit 0) a
def mul (a b : V) := V.mulDiv a b (lit 1)
/-- mulDiv64Sat: u64::MAX when the quotient needs more than 64 bits -/
def satDiv (a b d : V) := V.ite (mdFits a b d) (V.mulDiv a b d) (lit UM)
/-- mulDiv64CeilSat (the ceiling test as shipped: wrapping `q * d == a * b`) -/
def ceilSat (a b d : V) :=
  V.ite (mdFits a b d) (.ite (.eq (V.mulDiv a b d) (lit UM)) (lit UM)
    (.ite (.eq (mul (V.mulDiv a b d) d) (mul a b)) (V.mulDiv a b d) (add (V.mulDiv a b d) (lit 1)))) (lit UM)
/-- mulDiv64Ceil and its failures (quotient beyond 64 bits; a ceiling of 2^64) -/
def ceil (a b d : V) := V.ite (.eq (mul (V.mulDiv a b d) d) (mul a b)) (V.mulDiv a b d) (add (V.mulDiv a b d) (lit 1))
def ceilOk (a b d : V) : List C := [ mdFits a b d, .or (.eq (mul (V.mulDiv a b d) d) (mul a b)) (ne (V.mulDiv a b d) (lit UM)) ]

/-! the market's leg: the first active slot with the market's id -/
def match_ (j : Nat) := C.and (ne (fld 2 (legOff j 0) 1) (lit 0)) (.eq (u64 2 (legOff j 8)) (u64 1 M_marketId))
def legIdx : V := (List.range 8).foldr (fun j r => V.ite (match_ j) (lit j) r) (lit 8)
def sel (j : Nat) := C.eq legIdx (lit j)
/-- the found leg's field at offset `o`, width `w` -/
def leg (o w : Nat) : V := (List.range 8).foldr (fun j r => V.ite (sel j) (fld 2 (legOff j o) w) r) (lit 0)

def flag := V.ite (.le (lit 2) ixlen) (arg 1 1) (lit 0)
def probe := C.eq flag (lit 2)

/-! settleAndRefreshLeg (no bankruptcy) -/
def side := leg 1 1
def raw := leg 48 8
def pp := leg 64 8
def opn := C.and (ne side (lit 0)) (pos raw)
def ks := V.ite (.eq side (lit 1)) (u64 1 M_kLong) (u64 1 M_kShort)
def ek := leg 56 8
def gainC := C.and opn (lt ek ks)
def lossC := C.and opn (lt ks ek)
def tpp := u64 1 M_totalPosPnl
-- creditSatGain
def g := satDiv raw (sub ks ek) (lit PK)
def c8 := mn g (mn (sub (lit UM) pp) (sub (lit UM) tpp))
-- settleFirewallLoss
def l := ceilSat raw (sub ek ks) (lit PK)
def c127 := mn l pp
def c128 := sub l c127
def c130 := mn c128 (u64 2 F_cap)
def c131 := sub c128 c130
def c133 := mn c131 (leg 96 8)
def c134 := sub c131 c133
def c135 := add c130 c133
-- creditMarketFromLoser c135
def c137 := mn c135 (u64 1 M_insFronted)
def c138 := sub c135 c137
-- the state after settlement (the loss case writes only when its amount is positive)
def lp (c : C) := C.and lossC c
def pp1 := V.ite gainC (add pp c8) (.ite lossC (sub pp c127) pp)
def tpp1 := V.ite gainC (add tpp c8) (.ite (lp (pos c127)) (sub tpp c127) tpp)
def cap1 := V.ite (lp (pos c130)) (sub (u64 2 F_cap) c130) (u64 2 F_cap)
def lock1 := V.ite (lp (pos c133)) (sub (leg 96 8) c133) (leg 96 8)
def flock1 := V.ite (lp (pos c133)) (sub (u64 2 F_lockedMm) c133) (u64 2 F_lockedMm)
def dtc1 := V.ite (lp (pos c135)) (sub (u64 0 D_totalCapital) c135) (u64 0 D_totalCapital)
def repay := lp (.and (pos c135) (pos c137))
def resid := lp (.and (pos c135) (pos c138))
def insF1 := V.ite repay (sub (u64 1 M_insFronted) c137) (u64 1 M_insFronted)
def ins1 := V.ite repay (add (u64 1 M_insurance) c137) (u64 1 M_insurance)
def dti1 := V.ite repay (add (u64 0 D_totalInsurance) c137) (u64 0 D_totalInsurance)
def rp1 := V.ite resid (add (u64 1 M_realizedPool) c138) (u64 1 M_realizedPool)
def dtr1 := V.ite resid (add (u64 0 D_totalResidual) c138) (u64 0 D_totalResidual)
-- realizeWinnerPnl (pp1); the pool pays when it covers all positive PnL, else the fronted path
def active_ := C.eq (fld 1 M_status 1) (lit 0)
def rw := C.and (ne pp1 (lit 0)) active_
def poolPays := C.and rw (.and (.le tpp1 rp1) (pos tpp1))
def c7 := fld 1 M_maxFrontBps 2
def tryFront := C.and rw (.and (.not poolPays) (.and (pos c7) (pos tpp1)))
def c143 := V.ite (lt (sub (lit UM) insF1) ins1) (lit UM) (add ins1 insF1)
def c144 := V.ite (.eq c7 (lit BPS)) c143 (V.mulDiv c143 c7 (lit BPS))
def c145 := V.ite (lt insF1 c144) (mn (sub c144 insF1) ins1) (lit 0)
def fronts := C.and tryFront (.and (.le tpp1 (add rp1 c145)) (.le pp1 tpp1))
def c146 := mn pp1 rp1
def c147 := sub pp1 c146
def realize := C.or poolPays fronts
def fromPool := V.ite poolPays pp1 c146
def pp2 := V.ite realize (lit 0) pp1
def rp2 := V.ite realize (sub rp1 fromPool) rp1
def dtr2 := V.ite realize (sub dtr1 fromPool) dtr1
def fr := C.and fronts (pos c147)
def ins2 := V.ite fr (sub ins1 c147) ins1
def dti2 := V.ite fr (sub dti1 c147) dti1
def insF2 := V.ite fr (add insF1 c147) insF1
def cap2 := V.ite realize (add cap1 pp1) cap1
def dtc2 := V.ite realize (add dtc1 pp1) dtc1
def tpp2 := V.ite realize (sub tpp1 pp1) tpp1
/-! syncLegMargins -/
def oi := V.ite (.eq side (lit 1)) (u64 1 M_oiLong) (u64 1 M_oiShort)
def rawT := V.ite (.eq side (lit 1)) (u64 1 M_rawBasisLong) (u64 1 M_rawBasisShort)
def eff := V.ite opn (.ite (.eq rawT (lit 0)) (lit 0) (.ite (.le rawT oi) raw (ceil raw oi rawT))) (lit 0)
def effOk : List C := (ceilOk raw oi rawT).map (wh (.and opn (.and (ne rawT (lit 0)) (.not (.le rawT oi)))))
def dust := mul (.ite (.or (.or (.eq rawT (lit 0)) (.le rawT oi)) (.eq eff (lit 0))) (lit 0) (lit 1))
  (add (.mulDiv (sub eff (lit 1)) (lit 1) (lit 2000000)) (lit 1))
def q1 := ceil eff (u64 1 M_markPrice) (lit SCALE)
def q2 (o : Nat) := ceil q1 (u64 1 o) (lit BPS)
def marg0 (o : Nat) := V.ite (.eq eff (lit 0)) (lit 0) (.ite (lt (add (q2 o) dust) (u64 1 M_minMm)) (u64 1 M_minMm) (add (q2 o) dust))
def margOk (o : Nat) : List C := ((ceilOk eff (u64 1 M_markPrice) (lit SCALE)) ++ ceilOk q1 (u64 1 o) (lit BPS) ++
  [ noCarry (q2 o) dust ]).map (wh (ne eff (lit 0)))
def marg (o : Nat) := V.ite (.and opn (lt (marg0 o) (u64 1 M_minMm))) (u64 1 M_minMm) (marg0 o)
def mmN := marg M_mmBps
def imN := marg M_imBps
def keep (f : Nat) (old : V) := V.ite (.le old (u64 2 f)) (sub (u64 2 f) old) (lit 0)
def mmT := add (keep F_mm (leg 72 8)) mmN
def imT := add (keep F_im (leg 80 8)) imN
-- the lockedMm rebalance against free capital
def down := lt mmN lock1
def c115d := sub lock1 mmN
def c115u := sub mmN lock1
def c113u := mn c115u cap2
def upC := C.and (.not down) (.and (lt lock1 mmN) (pos c113u))
def lock2 := V.ite down mmN (.ite upC (add lock1 c113u) lock1)
def flock2 := V.ite down (sub flock1 c115d) (.ite upC (add flock1 c113u) flock1)
def cap3 := V.ite down (add cap2 c115d) (.ite upC (sub cap2 c113u) cap2)
/-! freeLegIfEmpty -/
def freed := C.and (ne (leg 0 1) (lit 0)) (.and (.and (.eq side (lit 0)) (.eq raw (lit 0))) (.and (.eq pp2 (lit 0)) (.eq lock2 (lit 0))))

/-! the bankrupt probe (optFlag 2) -/
def pks := V.ite (.eq side (lit 1)) (u64 1 M_kLong) (u64 1 M_kShort)
def ploss := ceilSat raw (sub ek pks) (lit PK)

/-- a check on the settle path (not the probe) -/
def st (c : C) := wh (.not probe) c
def stL (cs : List C) (e : Nat) : List (C × Nat) := cs.map fun c => (st c, e)
/-- the field writes on the settle path; on the probe path the probe's -/
def put8 (i o : Nat) (v : V) := E.put i o 8 (.ite probe (u64 i o) v)
def legPut (o w : Nat) (v : V) (pv : V → V) : List E :=
  (List.range 8).map fun j => E.put 2 (legOff j o) w (.ite (sel j) (.ite probe (pv (fld 2 (legOff j o) w)) v) (fld 2 (legOff j o) w))
end Rf
open Svm V C

open Rf in
def refresh : H where
  checks :=
    [ (nAccsGe 3, E_KEYS), (nodup 3, E_ALIAS), (writable 0, E_ACCDATA), (writable 1, E_ACCDATA), (writable 2, E_ACCDATA)
    , (owned 0, E_OWNER), (.eq (dlen 0) (lit 136), E_ACCDATA), (magic 0 DEX, E_MAGIC)
    , (owned 1, E_OWNER), (.eq (dlen 1) (lit 464), E_ACCDATA), (magic 1 MARKET, E_MAGIC)
    , (owned 2, E_OWNER), (.eq (dlen 2) (lit 976), E_ACCDATA), (magic 2 PFL, E_MAGIC)
    , (hasOne 1 M_dex 0, E_DEXMM), (hasOne 2 24 0, E_DEXMM)
    , (.or (.eq (fld 1 M_status 1) (lit 0)) (.eq (fld 1 M_status 1) (lit 1)), 101)
    , (lt legIdx (lit 8), 125)
    , ((List.range 8).foldr (fun j r => C.and (wh (sel j) (hasOne 2 (legOff j 16) 1)) r) (.eq (lit 0) (lit 0)), E_MKTMM)
    -- the bankrupt probe
    , (wh probe (.and (ne side (lit 0)) (pos raw)), E_HEALTHY), (wh probe (lt pks ek), E_HEALTHY)
    , (wh probe (noCarry pp (u64 2 F_cap)), E_OVERFLOW), (wh probe (noCarry (add pp (u64 2 F_cap)) (leg 96 8)), E_OVERFLOW)
    , (wh probe (lt (add (add pp (u64 2 F_cap)) (leg 96 8)) ploss), E_HEALTHY)
    -- settle
    , (st (.eq flag (lit 0)), E_PARAMS)
    , (st (wh (lp (pos c127)) (.le c127 tpp)), E_OVERFLOW)
    , (st (wh (lp (pos c133)) (.le c133 (u64 2 F_lockedMm))), E_OVERFLOW)
    , (st (wh lossC (.eq c134 (lit 0))), E_MARGIN)
    , (st (wh (lp (pos c135)) (.le c135 (u64 0 D_totalCapital))), E_OVERFLOW)
    , (st (wh repay (.le c137 (u64 1 M_insFronted))), E_OVERFLOW), (st (wh repay (noCarry (u64 1 M_insurance) c137)), E_OVERFLOW)
    , (st (wh repay (noCarry (u64 0 D_totalInsurance) c137)), E_OVERFLOW)
    , (st (wh resid (noCarry (u64 1 M_realizedPool) c138)), E_OVERFLOW), (st (wh resid (noCarry (u64 0 D_totalResidual) c138)), E_OVERFLOW)
    , (st (wh poolPays (.le pp1 rp1)), E_OVERFLOW), (st (wh poolPays (.le pp1 dtr1)), E_OVERFLOW)
    , (st (wh poolPays (noCarry cap1 pp1)), E_OVERFLOW), (st (wh poolPays (noCarry dtc1 pp1)), E_OVERFLOW)
    , (st (wh poolPays (.le pp1 tpp1)), E_OVERFLOW)
    , (st (wh (.and tryFront (ne c7 (lit BPS))) (mdFits c143 c7 (lit BPS))), E_OVERFLOW)
    , (st (wh tryFront (noCarry rp1 c145)), E_OVERFLOW)
    , (st (wh (.and fronts (pos c146)) (.le c146 rp1)), E_OVERFLOW), (st (wh (.and fronts (pos c146)) (.le c146 dtr1)), E_OVERFLOW)
    , (st (wh fr (.le c147 ins1)), E_OVERFLOW), (st (wh fr (.le c147 dti1)), E_OVERFLOW), (st (wh fr (noCarry insF1 c147)), E_OVERFLOW)
    , (st (wh fronts (noCarry cap1 pp1)), E_OVERFLOW), (st (wh fronts (noCarry dtc1 pp1)), E_OVERFLOW)
    , (st (wh fronts (.le pp1 tpp1)), E_OVERFLOW) ]
    ++ stL effOk E_OVERFLOW ++ stL (margOk M_mmBps) E_OVERFLOW ++ stL (margOk M_imBps) E_OVERFLOW ++
    [ (st (noCarry (keep F_mm (leg 72 8)) mmN), E_OVERFLOW), (st (noCarry (keep F_im (leg 80 8)) imN), E_OVERFLOW)
    , (st (wh down (.le c115d flock1)), E_OVERFLOW), (st (wh down (noCarry cap2 c115d)), E_OVERFLOW)
    , (st (wh upC (noCarry flock1 c113u)), E_OVERFLOW) ]
  effs :=
    [ put8 1 M_totalPosPnl tpp2, put8 1 M_realizedPool rp2, put8 1 M_insurance ins2, put8 1 M_insFronted insF2
    , put8 1 M_cumRepaid (.ite repay (add (u64 1 M_cumRepaid) c137) (u64 1 M_cumRepaid))
    , put8 1 M_cumFronted (.ite fr (add (u64 1 M_cumFronted) c147) (u64 1 M_cumFronted))
    , put8 0 D_totalCapital dtc2, put8 0 D_totalResidual dtr2, put8 0 D_totalInsurance dti2
    , put8 2 F_cap cap3, put8 2 F_lockedMm flock2, put8 2 F_mm mmT, put8 2 F_im imT ] ++
    -- the leg: cleared when freed; on the probe path only the bankrupt mark and the refresh slot
    legPut 56 8 (.ite freed (lit 0) (.ite opn ks ek)) id ++ legPut 64 8 (.ite freed (lit 0) pp2) id ++
    legPut 72 8 (.ite freed (lit 0) mmN) id ++ legPut 80 8 (.ite freed (lit 0) imN) id ++
    legPut 88 8 (.ite freed (lit 0) slot) (fun _ => slot) ++ legPut 2 1 (lit 0) (fun _ => lit 1) ++
    legPut 3 1 (.ite freed (lit 0) (.ite (.eq (u64 1 M_lastOracleSlot) slot) (lit 1) (lit 0))) id ++
    legPut 96 8 (.ite freed (lit 0) lock2) id ++
    legPut 0 1 (.ite freed (lit 0) (leg 0 1)) id ++ legPut 1 1 (.ite freed (lit 0) side) id ++ legPut 4 4 (.ite freed (lit 0) (leg 4 4)) id ++
    legPut 8 8 (.ite freed (lit 0) (leg 8 8)) id ++ legPut 48 8 (.ite freed (lit 0) raw) id ++
    (List.range 8).map fun j => E.put 2 (legOff j 16) 32 (.ite (.and (sel j) (.and (.not probe) freed)) (lit 0) (fld 2 (legOff j 16) 32))

/-- the leg-ledger slice's dispatch: RefreshLeg (op 10) -/
def coreL (Wd : World) (ix : Ix) (db : Db) : Except Nat Db :=
  if ix.data.size < 1 then .error E_IXDATA else
  match rd ix.data 0 1 with
  | 10 => run Wd refresh ix db
  | _ => .error E_INSTR

end Impl
