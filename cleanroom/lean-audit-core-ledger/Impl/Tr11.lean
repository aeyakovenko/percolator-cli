import Impl.Refresh
/-! CORE OP 11 Trade, modes 0 (open / increase) and 1 (bilateral close) (clean room, from percolator-antt
`Prog/Core/Trade.antt` `trade` / `tradeCore` / `tradeOpen` / `tradeClose` / `bilateralReduce`, `Kernel.antt` `settleLeg` /
`syncLeg`, `Fresh.antt` `oracleFresh` / `requireIm`, `Life.antt` `findLeg` / `freeLegIfEmpty`). Accounts: 0 dex (W),
1 mkt (W), 2 pflL (W), 3 ownerL (S), 4 pflS (W), 5 ownerS (S). Data [11, mode u8, qty u64, execPrice u64?].
The shipped handler runs sequentially; here it is a sequence of STAGES (each a declared handler on the state the
previous one left), cut where a local crosses a write that later code reads. The per-portfolio kernels (alloc, settle,
sync, free) are declared over accounts [dex, mkt, pfl] and run for pflL / pflS by remapping (`at3`); settle reuses
RefreshLeg's settle values (`Rf`), sync its margin values. Within a stage, checks that the shipped code interleaves
with another stage's checks all fail with the same code (arithmeticOverflow), so the first failure is unchanged. -/
namespace Impl.Tr11
open Svm V C
open Rf (UM legOff mn pos ceil ceilOk M_status M_marketId M_dex M_markPrice M_lastOracleSlot M_imBps M_mmBps
  M_oiLong M_oiShort M_rawBasisLong M_rawBasisShort M_kLong M_kShort M_minMm F_lockedMm F_cap F_mm F_im)

def M_maxStaleness := 112
def M_tradeFeeBps := 152
def M_maxMoveBps := 160
def M_maxOi := 168
def M_adlLong := 240
def M_adlShort := 248
def M_activeLegs := 288
def M_rewardAccrued := 304
def M_fundingCfg := 344
def M_premiumEwma := 352
def D_totalCapital := 96
def D_totalRewards := 120
def K_ZERO := 0x4000000000000000
def PREM_ZERO := 0x4000000000000000
def ADL_ONE := 1000000000
def MAX_RAW := 10000000000000000
def MAX_PRICE := 1000000000000
def MAX_NOTIONAL := 100000000000000000
def MAX_PREM_W := 250000
def E_OILIM := 114
def E_ADL := 115
def E_STALELEG := 122
def E_FULL := 124
def E_NOLEG := 125
def E_STATUS := 101

/-- the per-portfolio kernels see the instruction's accounts [dex, mkt, p] -/
def at3 (ix : Ix) (p : Nat) : Ix :=
  { ix with keys := #[ix.key 0, ix.key 1, ix.key p], signer := #[false, false, false], writable := #[true, true, true] }

/-! portfolio `p`'s leg on the market (findLeg): the first active slot with the market's id -/
def matchP (p j : Nat) := C.and (ne (fld p (legOff j 0) 1) (lit 0)) (.eq (u64 p (legOff j 8)) (u64 1 M_marketId))
def idxP (p : Nat) : V := (List.range 8).foldr (fun j r => V.ite (matchP p j) (lit j) r) (lit 8)
def selP (p j : Nat) := C.eq (idxP p) (lit j)
def legP (p o w : Nat) : V := (List.range 8).foldr (fun j r => V.ite (selP p j) (fld p (legOff j o) w) r) (lit 0)
def putLeg (p o w : Nat) (v : V) : List E :=
  (List.range 8).map fun j => E.put p (legOff j o) w (.ite (selP p j) v (fld p (legOff j o) w))
def keyOk (p : Nat) := (List.range 8).foldr (fun j r => C.and (wh (selP p j) (hasOne p (legOff j 16) 1)) r) (.eq (lit 0) (lit 0))
def ovf (cs : List C) : List (C × Nat) := cs.map fun c => (c, E_OVERFLOW)

/-! ===== the per-portfolio kernels (account 2 = the portfolio) ===== -/

/-- findOrAllocLegSlot: the leg if found (its market key checked), else the first inactive slot, initialised -/
def free1 : V := (List.range 8).foldr (fun j r => V.ite (.eq (fld 2 (legOff j 0) 1) (lit 0)) (lit j) r) (lit 8)
def newAt (j : Nat) := C.and (.eq Rf.legIdx (lit 8)) (.eq free1 (lit j))
def alloc : H where
  checks := [ (keyOk 2, E_MKTMM), (wh (.eq Rf.legIdx (lit 8)) (lt free1 (lit 8)), E_FULL) ]
  effs := (List.range 8).flatMap fun j =>
    let w (o n : Nat) (v : V) := E.put 2 (legOff j o) n (.ite (newAt j) v (fld 2 (legOff j o) n))
    [ w 0 1 (lit 1), w 1 1 (lit 0), w 8 8 (u64 1 M_marketId), w 16 32 (key 1), w 48 8 (lit 0), w 56 8 (lit K_ZERO)
    , w 64 8 (lit 0), w 72 8 (lit 0), w 80 8 (lit 0), w 88 8 (lit 0), w 96 8 (lit 0) ]

open Rf in
/-- settleAndRefreshLeg's settlement (no bankruptcy), RefreshLeg's settle values; the margin sync is `sync` -/
def settle : H where
  checks :=
    [ (wh (lp (pos c127)) (.le c127 tpp), E_OVERFLOW), (wh (lp (pos c133)) (.le c133 (u64 2 F_lockedMm)), E_OVERFLOW)
    , (wh lossC (.eq c134 (lit 0)), E_MARGIN), (wh (lp (pos c135)) (.le c135 (u64 0 Rf.D_totalCapital)), E_OVERFLOW)
    , (wh repay (.le c137 (u64 1 M_insFronted)), E_OVERFLOW), (wh repay (noCarry (u64 1 M_insurance) c137), E_OVERFLOW)
    , (wh repay (noCarry (u64 0 D_totalInsurance) c137), E_OVERFLOW)
    , (wh resid (noCarry (u64 1 M_realizedPool) c138), E_OVERFLOW), (wh resid (noCarry (u64 0 D_totalResidual) c138), E_OVERFLOW)
    , (wh poolPays (.le pp1 rp1), E_OVERFLOW), (wh poolPays (.le pp1 dtr1), E_OVERFLOW)
    , (wh poolPays (noCarry cap1 pp1), E_OVERFLOW), (wh poolPays (noCarry dtc1 pp1), E_OVERFLOW), (wh poolPays (.le pp1 tpp1), E_OVERFLOW)
    , (wh (.and tryFront (ne c7 (lit BPS))) (mdFits c143 c7 (lit BPS)), E_OVERFLOW), (wh tryFront (noCarry rp1 c145), E_OVERFLOW)
    , (wh (.and fronts (pos c146)) (.le c146 rp1), E_OVERFLOW), (wh (.and fronts (pos c146)) (.le c146 dtr1), E_OVERFLOW)
    , (wh fr (.le c147 ins1), E_OVERFLOW), (wh fr (.le c147 dti1), E_OVERFLOW), (wh fr (noCarry insF1 c147), E_OVERFLOW)
    , (wh fronts (noCarry cap1 pp1), E_OVERFLOW), (wh fronts (noCarry dtc1 pp1), E_OVERFLOW), (wh fronts (.le pp1 tpp1), E_OVERFLOW) ]
  effs :=
    [ E.put 1 M_totalPosPnl 8 tpp2, .put 1 M_realizedPool 8 rp2, .put 1 M_insurance 8 ins2, .put 1 M_insFronted 8 insF2
    , .put 1 M_cumRepaid 8 (.ite repay (add (u64 1 M_cumRepaid) c137) (u64 1 M_cumRepaid))
    , .put 1 M_cumFronted 8 (.ite fr (add (u64 1 M_cumFronted) c147) (u64 1 M_cumFronted))
    , .put 0 Rf.D_totalCapital 8 dtc2, .put 0 D_totalResidual 8 dtr2, .put 0 D_totalInsurance 8 dti2
    , .put 2 F_cap 8 cap2, .put 2 F_lockedMm 8 flock1 ] ++
    (List.range 8).flatMap fun j =>
      let w (o : Nat) (v : V) := E.put 2 (legOff j o) 8 (.ite (sel j) v (fld 2 (legOff j o) 8))
      [ w 56 (.ite opn ks ek), w 64 pp2, w 96 lock1 ]

/-! syncLegMargins: RefreshLeg's margins (`Rf.mmN` / `Rf.imN` read the leg as it is now); the lock rebalance -/
def lk0 := Rf.leg 96 8
def dn := lt Rf.mmN lk0
def dD := sub lk0 Rf.mmN
def dU := mn (sub Rf.mmN lk0) (u64 2 F_cap)
def upC := C.and (.not dn) (.and (lt lk0 Rf.mmN) (pos dU))
def lockS := V.ite dn Rf.mmN (.ite upC (add lk0 dU) lk0)
def flockS := V.ite dn (sub (u64 2 F_lockedMm) dD) (.ite upC (add (u64 2 F_lockedMm) dU) (u64 2 F_lockedMm))
def capS := V.ite dn (add (u64 2 F_cap) dD) (.ite upC (sub (u64 2 F_cap) dU) (u64 2 F_cap))
def sync : H where
  checks := ovf (Rf.effOk ++ Rf.margOk M_mmBps ++ Rf.margOk M_imBps) ++
    [ (noCarry (Rf.keep F_mm (Rf.leg 72 8)) Rf.mmN, E_OVERFLOW), (noCarry (Rf.keep F_im (Rf.leg 80 8)) Rf.imN, E_OVERFLOW)
    , (wh dn (.le dD (u64 2 F_lockedMm)), E_OVERFLOW), (wh dn (noCarry (u64 2 F_cap) dD), E_OVERFLOW)
    , (wh upC (noCarry (u64 2 F_lockedMm) dU), E_OVERFLOW) ]
  effs :=
    [ E.put 2 F_mm 8 Rf.mmT, .put 2 F_im 8 Rf.imT, .put 2 F_cap 8 capS, .put 2 F_lockedMm 8 flockS ] ++
    (List.range 8).flatMap fun j =>
      let w (o n : Nat) (v : V) := E.put 2 (legOff j o) n (.ite (Rf.sel j) v (fld 2 (legOff j o) n))
      [ w 72 8 Rf.mmN, w 80 8 Rf.imN, w 88 8 slot, w 2 1 (lit 0)
      , w 3 1 (.ite (.eq (u64 1 M_lastOracleSlot) slot) (lit 1) (lit 0)), w 96 8 lockS ]

/-- freeLegIfEmpty: a flat, settled, unlocked leg's 13 words are zeroed -/
def freeC := C.and (ne (Rf.leg 0 1) (lit 0))
  (.and (.and (.eq (Rf.leg 1 1) (lit 0)) (.eq (Rf.leg 48 8) (lit 0))) (.and (.eq (Rf.leg 64 8) (lit 0)) (.eq (Rf.leg 96 8) (lit 0))))
def free : H where
  checks := []
  effs := (List.range 8).flatMap fun j => (List.range 13).map fun k =>
    E.put 2 (legOff j (8 * k)) 8 (.ite (.and (Rf.sel j) freeC) (lit 0) (fld 2 (legOff j (8 * k)) 8))

/-! ===== the trade's own stages (pflL = 2, pflS = 4) ===== -/
def mode := arg 1 1
def Q := arg 2 8
def EX := V.ite (.le (lit 18) ixlen) (arg 10 8) (lit 0)
def mk := u64 1 M_markPrice
def stat := fld 1 M_status 1

def head : H where
  checks :=
    [ (nAccsGe 6, E_KEYS), (nodup 5, E_ALIAS)
    , (.not (.or (.or (.eq (key 5) (key 0)) (.eq (key 5) (key 1))) (.or (.eq (key 5) (key 2)) (.eq (key 5) (key 4)))), E_ALIAS)
    , (.le (lit 10) ixlen, E_IXDATA), (signer 3, E_SIG), (signer 5, E_SIG)
    , (writable 0, E_ACCDATA), (writable 1, E_ACCDATA), (writable 2, E_ACCDATA), (writable 4, E_ACCDATA)
    , (owned 0, E_OWNER), (.eq (dlen 0) (lit 136), E_ACCDATA), (magic 0 DEX, E_MAGIC)
    , (owned 1, E_OWNER), (.eq (dlen 1) (lit 464), E_ACCDATA), (magic 1 MARKET, E_MAGIC)
    , (owned 2, E_OWNER), (.eq (dlen 2) (lit 976), E_ACCDATA), (magic 2 PFL, E_MAGIC)
    , (owned 4, E_OWNER), (.eq (dlen 4) (lit 976), E_ACCDATA), (magic 4 PFL, E_MAGIC)
    , (hasOne 1 M_dex 0, E_DEXMM), (hasOne 2 24 0, E_DEXMM), (hasOne 4 24 0, E_DEXMM)
    , (hasOne 2 56 3, E_OWNERMM), (hasOne 4 56 5, E_OWNERMM)
    , (.le EX (lit MAX_PRICE), E_PARAMS), (wh (ne mode (lit 4)) (lt (lit 0) Q), E_PARAMS)
    , (wh (ne mode (lit 4)) (.or (.or (.eq mode (lit 0)) (.eq mode (lit 1))) (.or (.eq mode (lit 2)) (.eq mode (lit 3)))), E_PARAMS) ]
  effs := []

/-- applyExecSpread: `a` pays `b` the spread when the exec price is above the mark, else `b` pays `a` -/
def spread (a b : Nat) (clamp : C) : H :=
  let on := C.and (ne EX (lit 0)) (ne EX mk)
  let d := V.ite (lt mk EX) (sub EX mk) (sub mk EX)
  let amt := ceil Q d (lit SCALE)
  let aP := C.and on (.and (pos amt) (lt mk EX))
  let bP := C.and on (.and (pos amt) (.not (lt mk EX)))
  { checks :=
      [ (wh (.and on clamp) (mdFits mk (sub (u64 1 M_imBps) (u64 1 M_mmBps)) (lit BPS)), E_OVERFLOW)
      , (wh (.and on clamp) (.le d (.mulDiv mk (sub (u64 1 M_imBps) (u64 1 M_mmBps)) (lit BPS))), E_EXEC) ] ++
      ovf ((ceilOk Q d (lit SCALE)).map (wh on)) ++
      [ (wh aP (.le amt (u64 a F_cap)), E_FUNDS), (wh aP (noCarry (u64 b F_cap) amt), E_OVERFLOW)
      , (wh bP (.le amt (u64 b F_cap)), E_FUNDS), (wh bP (noCarry (u64 a F_cap) amt), E_OVERFLOW) ]
    effs :=
      [ .put a F_cap 8 (.ite aP (sub (u64 a F_cap) amt) (.ite bP (add (u64 a F_cap) amt) (u64 a F_cap)))
      , .put b F_cap 8 (.ite aP (add (u64 b F_cap) amt) (.ite bP (sub (u64 b F_cap) amt) (u64 b F_cap))) ] }

/-! requirePortfolioIm (when `g`): every live leg refreshed this slot, unbankrupt, its lock covering its MM, on this
market, entry K current, post-oracle, its cached margins equal to the margins now; then IM <= cap + lockedMm -/
def lf (p k o w : Nat) := fld p (legOff k o) w
def oiG (sd : V) := V.ite (.eq sd (lit 1)) (u64 1 M_oiLong) (u64 1 M_oiShort)
def rtG (sd : V) := V.ite (.eq sd (lit 1)) (u64 1 M_rawBasisLong) (u64 1 M_rawBasisShort)
def effG (sd r : V) := V.ite (.eq (rtG sd) (lit 0)) (lit 0) (.ite (.le (rtG sd) (oiG sd)) r (ceil r (oiG sd) (rtG sd)))
def effOkG (sd r : V) : List C := (ceilOk r (oiG sd) (rtG sd)).map (wh (.and (ne (rtG sd) (lit 0)) (.not (.le (rtG sd) (oiG sd)))))
def dustG (sd r : V) := Rf.mul (.ite (.or (.or (.eq (rtG sd) (lit 0)) (.le (rtG sd) (oiG sd))) (.eq (effG sd r) (lit 0))) (lit 0) (lit 1))
  (add (.mulDiv (sub (effG sd r) (lit 1)) (lit 1) (lit 2000000)) (lit 1))
def q1G (sd r : V) := ceil (effG sd r) mk (lit SCALE)
def q2G (sd r : V) (o : Nat) := ceil (q1G sd r) (u64 1 o) (lit BPS)
def m0G (sd r : V) (o : Nat) := V.ite (.eq (effG sd r) (lit 0)) (lit 0)
  (.ite (lt (add (q2G sd r o) (dustG sd r)) (u64 1 M_minMm)) (u64 1 M_minMm) (add (q2G sd r o) (dustG sd r)))
def mOkG (sd r : V) (o : Nat) : List C := ((ceilOk (effG sd r) mk (lit SCALE)) ++ ceilOk (q1G sd r) (u64 1 o) (lit BPS) ++
  [ noCarry (q2G sd r o) (dustG sd r) ]).map (wh (ne (effG sd r) (lit 0)))
def mG (sd r : V) (o : Nat) := V.ite (.and (pos r) (lt (m0G sd r o) (u64 1 M_minMm))) (u64 1 M_minMm) (m0G sd r o)
def imOk (p : Nat) (g : C) : List (C × Nat) :=
  ((List.range 8).flatMap fun k =>
    let lv := C.and g (.and (ne (lf p k 0 1) (lit 0)) (ne (lf p k 1 1) (lit 0)))
    let sd := lf p k 1 1; let r := lf p k 48 8
    let ks := V.ite (.eq sd (lit 1)) (u64 1 M_kLong) (u64 1 M_kShort)
    [ (wh lv (.eq (lf p k 88 8) slot), E_STALELEG)
    , (wh lv (.and (.eq (lf p k 2 1) (lit 0)) (.le (lf p k 72 8) (lf p k 96 8))), E_MARGIN)
    , (wh lv (hasOne p (legOff k 16) 1), E_STALELEG)
    , (wh lv (owned 1), E_OWNER), (wh lv (.eq (dlen 1) (lit 464)), E_ACCDATA), (wh lv (magic 1 MARKET), E_MAGIC)
    , (wh lv (.eq (lf p k 2 1) (lit 0)), E_MARGIN), (wh lv (.eq (lf p k 56 8) ks), E_STALELEG)
    , (wh lv (.or (ne (u64 1 M_lastOracleSlot) slot) (.eq (lf p k 3 1) (lit 1))), E_STALELEG) ] ++
    ovf ((effOkG sd r ++ mOkG sd r M_mmBps).map (wh lv)) ++ [ (wh lv (.eq (lf p k 72 8) (mG sd r M_mmBps)), E_STALELEG) ] ++
    ovf ((mOkG sd r M_imBps).map (wh lv)) ++ [ (wh lv (.eq (lf p k 80 8) (mG sd r M_imBps)), E_STALELEG) ]) ++
  [ (wh g (noCarry (u64 p F_cap) (u64 p F_lockedMm)), E_OVERFLOW)
  , (wh g (.le (u64 p F_im) (add (u64 p F_cap) (u64 p F_lockedMm))), E_MARGIN) ]
def reqIm (p : Nat) (g : C) : H := { checks := imOk p g, effs := [] }

/-! ---- mode 0: open / increase -/
def openPre : H where
  checks := [ (.eq stat (lit 0), E_STATUS)
    , (.le (.ite (.le (u64 1 M_lastOracleSlot) slot) (sub slot (u64 1 M_lastOracleSlot)) (lit 0)) (u64 1 M_maxStaleness), E_STALE) ]
  effs := []
def openSide : H where
  checks := [ (.or (.eq (legP 2 1 1) (lit 0)) (.eq (legP 2 1 1) (lit 1)), E_SIDE)
            , (.or (.eq (legP 4 1 1) (lit 0)) (.eq (legP 4 1 1) (lit 2)), E_SIDE) ]
  effs := []

def oiL := u64 1 M_oiLong
def oiS := u64 1 M_oiShort
def rL := u64 1 M_rawBasisLong
def rS := u64 1 M_rawBasisShort
def oiL2 := add oiL Q
def oiS2 := add oiS Q
def mx := V.ite (lt oiS2 oiL2) oiL2 oiS2
/-- postAdlRawAddU64 qty oi raw -/
def pAdd (oi r : V) := V.ite (.eq r (lit 0)) Q (.ite (.eq oi r) Q (.ite (lt (.mulDiv Q r oi) Q) Q (.mulDiv Q r oi)))
def pAddOk (oi r : V) : List (C × Nat) :=
  [ (wh (ne r (lit 0)) (pos oi), E_ADL), (wh (.and (ne r (lit 0)) (ne oi r)) (lt oi r), E_PARAMS)
  , (wh (.and (ne r (lit 0)) (ne oi r)) (mdFits Q r oi), E_OVERFLOW) ]
def aL := pAdd oiL rL
def aS := pAdd oiS rS
def rL2 := add rL aL
def rS2 := add rS aS
/-- deriveAdlU64 oi raw -/
def adl (oi r : V) := V.ite (.or (.eq r (lit 0)) (.le r oi)) (lit ADL_ONE) (.mulDiv (lit ADL_ONE) oi r)
def adlOk (oi r : V) := (wh (.not (.or (.eq r (lit 0)) (.le r oi))) (mdFits (lit ADL_ONE) oi r), E_OVERFLOW)
/-- legCloseCap rawB oi raw -/
def lcc (b oi r : V) := V.ite (.eq r (lit 0)) (lit 0) (.ite (.le r oi) b (.mulDiv b oi r))
def lccOk (b oi r : V) := (wh (.not (.or (.eq r (lit 0)) (.le r oi))) (mdFits b oi r), E_OVERFLOW)
def nL := add (legP 2 48 8) aL
def nS := add (legP 4 48 8) aS
def n1 := ceil Q mk (lit SCALE)
def fee := ceil n1 (u64 1 M_tradeFeeBps) (lit BPS)
def feeOn := pos fee
def fee2 := add fee fee
/-- updatePremiumEwma (oiRef = the larger new OI side), inside the fee branch -/
def pmOn := C.and feeOn (.and (.not (.or (.or (.eq EX (lit 0)) (.eq mk (lit 0))) (.eq mx (lit 0)))) (ne (u64 1 M_fundingCfg) (lit 0)))
def pd := V.ite (.le mk EX) (sub EX mk) (sub mk EX)
def px := mn (.mulDiv (Rf.mul pd (lit SCALE)) (lit 1) mk) (Rf.mul (u64 1 M_maxMoveBps) (lit 100))
def pt := V.ite (.le mk EX) (add (lit PREM_ZERO) px) (sub (lit PREM_ZERO) px)
def pz := V.ite (.eq (u64 1 M_premiumEwma) (lit 0)) (lit PREM_ZERO) (u64 1 M_premiumEwma)
def pw := mn (.mulDiv (Rf.mul Q (lit SCALE)) (lit 1) mx) (lit MAX_PREM_W)
def pNew := V.ite (.le pz pt) (add pz (.mulDiv (Rf.mul (sub pt pz) pw) (lit 1) (lit SCALE)))
  (sub pz (.mulDiv (Rf.mul (sub pz pt) pw) (lit 1) (lit SCALE)))
def flL := C.eq (legP 2 1 1) (lit 0)
def flS := C.eq (legP 4 1 1) (lit 0)
def act1 := V.ite flL (add (u64 1 M_activeLegs) (lit 1)) (u64 1 M_activeLegs)
def act2 := V.ite flS (add act1 (lit 1)) act1
/-- the OI / raw-basis book, the fee and premium, and creditLegRaw for both legs (their syncs are `sync` stages) -/
def openBook : H where
  checks :=
    [ (noCarry oiL Q, E_OVERFLOW), (noCarry oiS Q, E_OVERFLOW)
    , (.and (.le oiL2 (u64 1 M_maxOi)) (.le oiS2 (u64 1 M_maxOi)), E_OILIM) ] ++
    ovf (ceilOk mx mk (lit SCALE)) ++ [ (.le (ceil mx mk (lit SCALE)) (lit MAX_NOTIONAL), E_OILIM) ] ++
    pAddOk oiL rL ++ pAddOk oiS rS ++
    [ (noCarry rL aL, E_OVERFLOW), (noCarry rS aS, E_OVERFLOW)
    , (.and (.and (.le rL2 (lit MAX_RAW)) (.le rS2 (lit MAX_RAW))) (.and (.le oiL2 rL2) (.le oiS2 rS2)), E_OILIM)
    , adlOk oiL2 rL2, adlOk oiS2 rS2
    , (noCarry (legP 2 48 8) aL, E_OVERFLOW), (noCarry (legP 4 48 8) aS, E_OVERFLOW)
    , lccOk nL oiL2 rL2, lccOk nS oiS2 rS2
    , (.and (pos (lcc nL oiL2 rL2)) (pos (lcc nS oiS2 rS2)), E_PARAMS) ] ++
    ovf (ceilOk Q mk (lit SCALE) ++ ceilOk n1 (u64 1 M_tradeFeeBps) (lit BPS)) ++
    [ (wh feeOn (.and (.le fee (u64 2 F_cap)) (.le fee (u64 4 F_cap))), E_FUNDS), (wh feeOn (noCarry fee fee), E_OVERFLOW)
    , (wh feeOn (.le fee2 (u64 0 D_totalCapital)), E_OVERFLOW), (wh feeOn (noCarry (u64 1 M_rewardAccrued) fee2), E_OVERFLOW)
    , (wh feeOn (noCarry (u64 0 D_totalRewards) fee2), E_OVERFLOW)
    , (wh flL (noCarry (u64 1 M_activeLegs) (lit 1)), E_OVERFLOW), (noCarry (legP 2 48 8) aL, E_OVERFLOW)
    , (wh flS (noCarry act1 (lit 1)), E_OVERFLOW), (noCarry (legP 4 48 8) aS, E_OVERFLOW) ]
  effs :=
    [ .put 2 F_cap 8 (.ite feeOn (sub (u64 2 F_cap) fee) (u64 2 F_cap)), .put 4 F_cap 8 (.ite feeOn (sub (u64 4 F_cap) fee) (u64 4 F_cap))
    , .put 0 D_totalCapital 8 (.ite feeOn (sub (u64 0 D_totalCapital) fee2) (u64 0 D_totalCapital))
    , .put 1 M_rewardAccrued 8 (.ite feeOn (add (u64 1 M_rewardAccrued) fee2) (u64 1 M_rewardAccrued))
    , .put 0 D_totalRewards 8 (.ite feeOn (add (u64 0 D_totalRewards) fee2) (u64 0 D_totalRewards))
    , .put 1 M_premiumEwma 8 (.ite pmOn pNew (u64 1 M_premiumEwma))
    , .put 1 M_oiLong 8 oiL2, .put 1 M_oiShort 8 oiS2, .put 1 M_rawBasisLong 8 rL2, .put 1 M_rawBasisShort 8 rS2
    , .put 1 M_adlLong 8 (adl oiL2 rL2), .put 1 M_adlShort 8 (adl oiS2 rS2), .put 1 M_activeLegs 8 act2 ] ++
    putLeg 2 1 1 (.ite flL (lit 1) (legP 2 1 1)) ++ putLeg 2 56 8 (.ite flL (u64 1 M_kLong) (legP 2 56 8)) ++ putLeg 2 48 8 nL ++
    putLeg 4 1 1 (.ite flS (lit 2) (legP 4 1 1)) ++ putLeg 4 56 8 (.ite flS (u64 1 M_kShort) (legP 4 56 8)) ++ putLeg 4 48 8 nS

/-! ---- mode 1: bilateral close -/
def closePre : H where
  checks := [ (.or (.eq stat (lit 0)) (.eq stat (lit 1)), E_STATUS)
    , (.and (lt (idxP 2) (lit 8)) (lt (idxP 4) (lit 8)), E_NOLEG), (keyOk 2, E_MKTMM), (keyOk 4, E_MKTMM)
    , (.and (.eq (legP 2 1 1) (lit 1)) (.eq (legP 4 1 1) (lit 2)), E_SIDE) ]
  effs := []
/-- proportionalRawRedU64 qty rawLeg rawSide oiSide -/
def prr (rl rm oi : V) := V.ite (.or (.eq oi (lit 0)) (.eq rm (lit 0))) rl
  (.ite (.eq oi rm) (mn Q rl) (mn (.ite (.eq (ceil Q rm oi) (lit 0)) (lit 1) (ceil Q rm oi)) rl))
def prrOk (rl rm oi : V) : List C := (ceilOk Q rm oi).map (wh (.not (.or (.or (.eq oi (lit 0)) (.eq rm (lit 0))) (.eq oi rm))))
/-- sideCapAndRedU64 oi rMkt rLeg qty: the cap, the reduction -/
def scap (oi rm rl : V) := V.ite (.eq oi rm) (mn rl oi) (mn (.mulDiv rl oi rm) oi)
def sred (oi rm rl : V) := V.ite (.eq Q (scap oi rm rl)) rl (prr rl rm oi)
def scrOk (oi rm rl : V) : List (C × Nat) :=
  [ (.and (.and (.le Q oi) (pos rl)) (pos rm), E_PARAMS), (wh (ne oi rm) (mdFits rl oi rm), E_OVERFLOW)
  , (.le Q (scap oi rm rl), E_PARAMS) ] ++ ovf (prrOk rl rm oi) ++
  [ (.and (.and (pos (sred oi rm rl)) (.le (sred oi rm rl) rl)) (.le (sred oi rm rl) rm), E_PARAMS) ]
def lL := legP 2 48 8
def lS := legP 4 48 8
def dL := sred oiL rL lL
def dS := sred oiS rS lS
def coL2 := sub oiL Q
def coS2 := sub oiS Q
def lL' := sub lL dL
def lS' := sub lS dS
def hRL := lcc lL' coL2 (sub rL dL)
def hRS := lcc lS' coS2 (sub rS dS)
/-- the raw actually removed per side (redL' / redS') -/
def xL := V.ite (C.and (pos lL') (.and (.not (pos lS')) (.eq hRL (lit 0)))) lL dL
def xS := V.ite (C.and (pos lS') (.and (.not (pos lL')) (.eq hRS (lit 0)))) lS dS
def nrL := sub rL xL
def nrS := sub rS xS
def dbL := sub lL xL
def dbS := sub lS xS
def actD1 := V.ite (.eq dbL (lit 0)) (sub (u64 1 M_activeLegs) (lit 1)) (u64 1 M_activeLegs)
def actD2 := V.ite (.eq dbS (lit 0)) (sub actD1 (lit 1)) actD1
/-- sideCapAndRed both sides, bilateralReduceCore, debitLegRaw for both legs (their syncs are `sync` stages) -/
def closeBook : H where
  checks := scrOk oiL rL lL ++ scrOk oiS rS lS ++
    [ (.and (.and (.and (.le Q oiL) (.le Q oiS)) (.and (pos dL) (pos dS))) (.and (.le dL rL) (.le dS rS)), E_PARAMS)
    , (.and (.and (.le dL lL) (.le dS lS)) (.and (.le lL rL) (.le lS rS)), E_PARAMS)
    , (.and (.le coL2 (sub rL dL)) (.le coS2 (sub rS dS)), E_PARAMS)
    , (wh (pos lL') (lccOk lL' coL2 (sub rL dL)).1, E_OVERFLOW), (wh (.and (pos lL') (pos lS')) (pos hRL), E_PARAMS)
    , (wh (pos lS') (lccOk lS' coS2 (sub rS dS)).1, E_OVERFLOW), (wh (.and (pos lS') (pos lL')) (pos hRS), E_PARAMS)
    , (.and (.le coL2 nrL) (.le coS2 nrS), E_PARAMS), adlOk coL2 nrL, adlOk coS2 nrS
    , (wh (.eq dbL (lit 0)) (.le (lit 1) (u64 1 M_activeLegs)), E_OVERFLOW), (wh (.eq dbS (lit 0)) (.le (lit 1) actD1), E_OVERFLOW) ]
  effs :=
    [ .put 1 M_oiLong 8 coL2, .put 1 M_oiShort 8 coS2, .put 1 M_rawBasisLong 8 nrL, .put 1 M_rawBasisShort 8 nrS
    , .put 1 M_adlLong 8 (adl coL2 nrL), .put 1 M_adlShort 8 (adl coS2 nrS), .put 1 M_activeLegs 8 actD2 ] ++
    putLeg 2 48 8 dbL ++ putLeg 2 1 1 (.ite (.eq dbL (lit 0)) (lit 0) (legP 2 1 1)) ++
    putLeg 4 48 8 dbS ++ putLeg 4 1 1 (.ite (.eq dbS (lit 0)) (lit 0) (legP 4 1 1))
/-- after the spread: the side that paid it re-checks its IM -/
def closeIm : C := C.and (ne EX (lit 0)) (ne EX mk)
end Tr11
open Svm V C Tr11

/-- a run of stages, each on the state the previous one left -/
def runAll (Wd : World) : List (H × Ix) → Db → Except Nat Db
  | [], d => .ok d
  | (h, ix) :: hs, d => do let d ← run Wd h ix d; runAll Wd hs d

/-- mode 0, the stages in the shipped order -/
def openStages (ix : Ix) : List (H × Ix) :=
  [ (openPre, ix), (alloc, at3 ix 2), (alloc, at3 ix 4), (openSide, ix)
  , (settle, at3 ix 2), (sync, at3 ix 2), (settle, at3 ix 4), (sync, at3 ix 4)
  , (spread 2 4 (.eq (lit 0) (lit 0)), ix), (openBook, ix), (sync, at3 ix 2), (sync, at3 ix 4)
  , (reqIm 2 (.eq (lit 0) (lit 0)), ix), (reqIm 4 (.eq (lit 0) (lit 0)), ix) ]

/-- mode 1, the stages in the shipped order (the shipped trade passes A_WIDE = 1: the close's spread is not clamped) -/
def closeStages (ix : Ix) : List (H × Ix) :=
  [ (closePre, ix), (settle, at3 ix 2), (sync, at3 ix 2), (settle, at3 ix 4), (sync, at3 ix 4)
  , (closeBook, ix), (sync, at3 ix 2), (sync, at3 ix 4)
  , (spread 4 2 (.not (.eq (lit 0) (lit 0))), ix)
  , (reqIm 4 (.and closeIm (lt mk EX)), ix), (reqIm 2 (.and closeIm (.not (lt mk EX))), ix)
  , (free, at3 ix 2), (free, at3 ix 4) ]

/-- Trade over a stage runner `ra`: the head, then the mode's stages -/
def trWith (ra : List (H × Ix) → Db → Except Nat Db) (Wd : World) (ix : Ix) (db : Db) : Except Nat Db := do
  let d ← run Wd head ix db
  if rd ix.data 1 1 = 0 then ra (openStages ix) d
  else if rd ix.data 1 1 = 1 then ra (closeStages ix) d
  else .error E_INSTR  -- modes 2 / 3 (hand-off) and 4 (netted): NOT YET PORTED

def tr11 (Wd : World) : Ix → Db → Except Nat Db := trWith (runAll Wd) Wd

/-- the leg-ledger slice's dispatch: RefreshLeg (op 10), Trade (op 11) -/
def coreLT (Wd : World) (ix : Ix) (db : Db) : Except Nat Db :=
  if ix.data.size < 1 then .error E_IXDATA else
  match rd ix.data 0 1 with
  | 10 => run Wd refresh ix db
  | 11 => tr11 Wd ix db
  | _ => .error E_INSTR

end Impl
