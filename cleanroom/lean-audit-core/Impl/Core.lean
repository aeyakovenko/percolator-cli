import Svm.Core
/-! THE CORE SLICE, declared at byte level (clean room, from percolator-antt's Core model and the TS client's layouts):
DepositCollateral (1), OracleUpdate (4), WithdrawCollateral (7), Liquidate (12), TradeWithMatcher (23).
Simplified economics (one leg per portfolio, slot 0; linear PnL at the mark; open-from-flat trades), real offsets:
Dex (136): magic u32 @0, vaultBalance @88, totalCapital @96, totalInsurance @104.
Market (464): magic u32 @0, dex @16, oracleAuth @48, markPrice @80, lastOracleSlot @88, maxStaleness @112, imBps @128,
mmBps @136, liqFeeBps @144, tradeFeeBps @152, maxMoveBps @160, insurance @184, oiLong @208, oiShort @216.
Portfolio (976): magic u32 @0, dex @24, owner @56, capital @88, matcherCtx @112; leg 0 @144: active u8 @144, side u8 @145
(0 long, 1 short), market @160, qty @192, entry price @200.
Matcher ctx (owned by the matcher program): quote price @16, LP portfolio @80. -/
namespace Impl
open Svm V C

def E_IXDATA := 0x300000000
def E_ACCDATA := 0x400000000
def E_SIG := 0x800000000
def E_KEYS := 0xb00000000
def E_OWNER := 0x1200000000
def E_OVERFLOW := 0x1800000000
def E_MAGIC := 100
def E_AUTH := 102
def E_PARAMS := 103
def E_CLAMP := 104
def E_STALE := 106
def E_MARGIN := 107
def E_FUNDS := 108
def E_ALIAS := 109
def E_MKTMM := 110
def E_OWNERMM := 111
def E_HEALTHY := 116
def E_SIDE := 121
def E_INSTR := 123
def E_SAMESLOT := 126
def E_DEXMM := 127
def E_EXEC := 130
def DEX := 0x58454450
def MARKET := 0x50544B4D
def PFL := 0x4F4C4650
def SCALE := 1000000
def BPS := 10000

def u64 (i o : Nat) := fld i o 8
def ne (a b : V) := C.not (.eq a b)
def lt (a b : V) := C.not (.le b a)
def wh (g c : C) := C.or (.not g) c
def owned (i : Nat) := C.eq (owner i) prog
def magic (i m : Nat) := C.eq (fld i 0 4) (lit m)
def hasOne (i o j : Nat) := C.eq (fld i o 32) (key j)
def isDex (i : Nat) := C.and (owned i) (.and (.eq (dlen i) (lit 136)) (magic i DEX))
def isMkt (i : Nat) := C.and (owned i) (.and (.eq (dlen i) (lit 464)) (magic i MARKET))
def isPfl (i : Nat) := C.and (owned i) (.and (.eq (dlen i) (lit 976)) (magic i PFL))
def mul (a b : V) := V.mulDiv a b (lit 1)
def mulF (a b : V) := C.mdFits a b (lit 1)

/-! The portfolio `f`'s leg on market `m` at price `px`: notional, PnL (gain / loss), margin requirements -/
def active (f : Nat) := C.eq (fld f 144 1) (lit 1)
def qty (f : Nat) := u64 f 192
def entry (f : Nat) := u64 f 200
def long (f : Nat) := C.eq (fld f 145 1) (lit 0)
def up (f : Nat) (px : V) := C.le (entry f) px
def diff (f : Nat) (px : V) := V.ite (up f px) (sub px (entry f)) (sub (entry f) px)
def pnl (f : Nat) (px : V) := V.ite (active f) (.mulDiv (qty f) (diff f px) (lit SCALE)) (lit 0)
/-- the PnL is a gain when the price moved the leg's way -/
def gainSide (f : Nat) (px : V) := C.or (.and (long f) (up f px)) (.and (.not (long f)) (.not (up f px)))
def gain (f : Nat) (px : V) := V.ite (gainSide f px) (pnl f px) (lit 0)
def loss (f : Nat) (px : V) := V.ite (gainSide f px) (lit 0) (pnl f px)
def notional (f : Nat) (px : V) := V.ite (active f) (.mulDiv (qty f) px (lit SCALE)) (lit 0)
def req (f m o : Nat) (px : V) := V.mulDiv (notional f px) (u64 m o) (lit BPS)
/-- the arithmetic the margin test needs stays in u64 -/
def fits (f m o : Nat) (px : V) (cap : V) : List C :=
  [ .mdFits (qty f) (diff f px) (lit SCALE), .mdFits (qty f) px (lit SCALE), .mdFits (notional f px) (u64 m o) (lit BPS)
  , .noCarry cap (gain f px), .noCarry (loss f px) (req f m o px) ]
/-- equity at `px` (capital `cap`) covers the requirement at offset `o` (128 initial, 136 maintenance) -/
def covers (f m o : Nat) (px : V) (cap : V) := C.le (add (loss f px) (req f m o px)) (add cap (gain f px))
def fresh (m : Nat) := [ (noCarry (u64 m 88) (u64 m 112), E_OVERFLOW), (C.le slot (add (u64 m 88) (u64 m 112)), E_STALE) ]
def mark (m : Nat) := u64 m 80

/-! DepositCollateral. Accounts: 0 dex (W), 1 portfolio (W), 2 owner (S), 3 srcTok (W), 4 vault (W), 5 tokProg.
Data [1, amount u64]. -/
namespace Dep
def amt := arg 1 8
end Dep
open Dep in
def deposit : H where
  checks :=
    [ (nAccsGe 6, E_KEYS), (nodup 6, E_ALIAS), (.le (lit 9) ixlen, E_IXDATA), (writable 0, E_ACCDATA), (writable 1, E_ACCDATA)
    , (signer 2, E_SIG), (isDex 0, E_MAGIC), (isPfl 1, E_MAGIC), (hasOne 1 24 0, E_DEXMM), (hasOne 1 56 2, E_OWNERMM)
    , (ne amt (lit 0), E_PARAMS), (noCarry (u64 1 88) amt, E_OVERFLOW), (noCarry (u64 0 96) amt, E_OVERFLOW)
    , (noCarry (u64 0 88) amt, E_OVERFLOW) ]
  effs := [ .put 1 88 8 (add (u64 1 88) amt), .put 0 96 8 (add (u64 0 96) amt), .put 0 88 8 (add (u64 0 88) amt) ]
  cpi := some (.eq (lit 0) (lit 0), 5, [3, 4, 2], 9, [(0, 1, lit 3), (1, 8, amt)])

/-! OracleUpdate. Accounts: 0 market (W), 1 oracle authority (S). Data [4, price u64, publish slot u64]. The price moves
at most maxMoveBps from the mark (when there is one). -/
namespace Orc
def px := arg 1 8
def ps := arg 9 8
def mm := u64 0 160
end Orc
open Orc in
def oracle : H where
  checks :=
    [ (nAccsGe 2, E_KEYS), (nodup 2, E_ALIAS), (.le (lit 17) ixlen, E_IXDATA), (writable 0, E_ACCDATA), (signer 1, E_SIG)
    , (isMkt 0, E_MAGIC), (hasOne 0 48 1, E_AUTH), (ne px (lit 0), E_PARAMS), (.le ps slot, E_PARAMS)
    , (lt (u64 0 88) ps, E_SAMESLOT), (.le mm (lit BPS), E_PARAMS)
    , (mulF px (lit BPS), E_OVERFLOW), (mulF (mark 0) (add (lit BPS) mm), E_OVERFLOW)
    , (wh (ne (mark 0) (lit 0)) (.le (mul px (lit BPS)) (mul (mark 0) (add (lit BPS) mm))), E_CLAMP)
    , (wh (ne (mark 0) (lit 0)) (.le (mul (mark 0) (sub (lit BPS) mm)) (mul px (lit BPS))), E_CLAMP) ]
  effs := [ .put 0 80 8 px, .put 0 88 8 ps ]

/-! WithdrawCollateral. Accounts: 0 dex (W), 1 portfolio (W), 2 owner (S), 3 market, 4 dstTok (W), 5 vault (W),
6 tokProg. Data [7, amount u64]. The portfolio, after, covers its initial margin at a fresh mark. -/
namespace Wd
def amt := arg 1 8
def cap' := sub (u64 1 88) amt
end Wd
open Wd in
def withdraw : H where
  checks :=
    [ (nAccsGe 7, E_KEYS), (nodup 7, E_ALIAS), (.le (lit 9) ixlen, E_IXDATA), (writable 0, E_ACCDATA), (writable 1, E_ACCDATA)
    , (signer 2, E_SIG), (isDex 0, E_MAGIC), (isPfl 1, E_MAGIC), (isMkt 3, E_MAGIC), (hasOne 1 24 0, E_DEXMM)
    , (hasOne 1 56 2, E_OWNERMM), (hasOne 3 16 0, E_DEXMM), (wh (active 1) (hasOne 1 160 3), E_MKTMM) ]
    ++ fresh 3 ++
    [ (ne amt (lit 0), E_PARAMS), (.le amt (u64 1 88), E_FUNDS), (.le amt (u64 0 96), E_OVERFLOW), (.le amt (u64 0 88), E_OVERFLOW) ]
    ++ (fits 1 3 128 (mark 3) cap').map (·, E_OVERFLOW) ++ [ (covers 1 3 128 (mark 3) cap', E_MARGIN) ]
  effs := [ .put 1 88 8 cap', .put 0 96 8 (sub (u64 0 96) amt), .put 0 88 8 (sub (u64 0 88) amt) ]
  cpi := some (.eq (lit 0) (lit 0), 6, [5, 4, 5], 9, [(0, 1, lit 3), (1, 8, amt)])

/-! Liquidate. Accounts: 0 dex (W), 1 market (W), 2 portfolio (W), 3 keeper (S). Data [12]. Only below maintenance at a
fresh mark: the leg closes at the mark, the realized equity less the liquidation fee stays (0 when negative), and the
market's insurance pays (or takes) the difference to the old capital. -/
namespace Lq
def cap := u64 2 88
def px := mark 1
def eq := add cap (gain 2 px)
def owe := add (loss 2 px) (V.mulDiv (notional 2 px) (u64 1 144) (lit BPS))
def cap' := V.ite (.le owe eq) (sub eq owe) (lit 0)
def gains := C.le cap cap'
def dIns := V.ite gains (sub cap' cap) (sub cap cap')
def oi := V.ite (long 2) (lit 208) (lit 216)
end Lq
open Lq in
def liquidate : H where
  checks :=
    [ (nAccsGe 4, E_KEYS), (nodup 4, E_ALIAS), (writable 0, E_ACCDATA), (writable 1, E_ACCDATA), (writable 2, E_ACCDATA)
    , (signer 3, E_SIG), (isDex 0, E_MAGIC), (isMkt 1, E_MAGIC), (isPfl 2, E_MAGIC), (hasOne 1 16 0, E_DEXMM)
    , (hasOne 2 24 0, E_DEXMM), (active 2, E_SIDE), (hasOne 2 160 1, E_MKTMM) ]
    ++ fresh 1 ++
    [ (ne px (lit 0), E_STALE) ] ++ (fits 2 1 136 px cap).map (·, E_OVERFLOW) ++
    [ (.not (covers 2 1 136 px cap), E_HEALTHY)
    , (.mdFits (notional 2 px) (u64 1 144) (lit BPS), E_OVERFLOW), (noCarry (loss 2 px) (.mulDiv (notional 2 px) (u64 1 144) (lit BPS)), E_OVERFLOW)
    , (wh gains (.le dIns (u64 1 184)), E_FUNDS), (wh gains (.le dIns (u64 0 104)), E_FUNDS), (wh gains (noCarry (u64 0 96) dIns), E_OVERFLOW)
    , (wh (.not gains) (noCarry (u64 1 184) dIns), E_OVERFLOW), (wh (.not gains) (noCarry (u64 0 104) dIns), E_OVERFLOW)
    , (wh (.not gains) (.le dIns (u64 0 96)), E_OVERFLOW)
    , (wh (long 2) (.le (qty 2) (u64 1 208)), E_OVERFLOW), (wh (.not (long 2)) (.le (qty 2) (u64 1 216)), E_OVERFLOW) ]
  effs :=
    [ .put 2 88 8 cap', .put 2 144 1 (lit 0), .put 2 192 8 (lit 0)
    , .put 1 184 8 (.ite gains (sub (u64 1 184) dIns) (add (u64 1 184) dIns))
    , .put 0 104 8 (.ite gains (sub (u64 0 104) dIns) (add (u64 0 104) dIns))
    , .put 0 96 8 (.ite gains (add (u64 0 96) dIns) (sub (u64 0 96) dIns))
    , .put 1 208 8 (.ite (long 2) (sub (u64 1 208) (qty 2)) (u64 1 208))
    , .put 1 216 8 (.ite (long 2) (u64 1 216) (sub (u64 1 216) (qty 2))) ]

/-! TradeWithMatcher (open from flat). Accounts: 0 dex (W), 1 market (W), 2 taker portfolio (W), 3 taker owner (S),
4 LP portfolio (W), 5 matcher ctx, 6 matcher program. Data [23, taker side u8, qty u64]. The price is the matcher ctx's
quote, within maxMoveBps of a fresh mark; each side pays the trade fee to the market's insurance and covers its initial
margin at the mark after. The LP portfolio names the ctx, the ctx names the LP portfolio and is owned by the matcher. -/
namespace Tr
def side := arg 1 1
def q := arg 2 8
def p := u64 5 16
def mk := mark 1
def mm := u64 1 160
def fee := V.mulDiv (.mulDiv q p (lit SCALE)) (u64 1 152) (lit BPS)
/-- a fresh leg of `q` at `p` on side `s`, seen at the mark (the portfolio's own leg fields are not read) -/
def nUp := C.le p mk
def nDiff := V.ite nUp (sub mk p) (sub p mk)
def nPnl := V.mulDiv q nDiff (lit SCALE)
def nGain (lg : C) := V.ite (.or (.and lg nUp) (.and (.not lg) (.not nUp))) nPnl (lit 0)
def nLoss (lg : C) := V.ite (.or (.and lg nUp) (.and (.not lg) (.not nUp))) (lit 0) nPnl
def nIm := V.mulDiv (.mulDiv q mk (lit SCALE)) (u64 1 128) (lit BPS)
def tLong := C.eq side (lit 0)
def nCovers (f : Nat) (lg : C) := C.le (add (nLoss lg) nIm) (add (sub (u64 f 88) fee) (nGain lg))
end Tr
open Tr in
def trade : H where
  checks :=
    [ (nAccsGe 7, E_KEYS), (nodup 7, E_ALIAS), (.le (lit 10) ixlen, E_IXDATA), (writable 0, E_ACCDATA), (writable 1, E_ACCDATA)
    , (writable 2, E_ACCDATA), (writable 4, E_ACCDATA), (signer 3, E_SIG), (isDex 0, E_MAGIC), (isMkt 1, E_MAGIC)
    , (isPfl 2, E_MAGIC), (isPfl 4, E_MAGIC), (hasOne 1 16 0, E_DEXMM), (hasOne 2 24 0, E_DEXMM), (hasOne 4 24 0, E_DEXMM)
    , (hasOne 2 56 3, E_OWNERMM), (hasOne 4 112 5, E_AUTH), (.eq (owner 5) (key 6), E_AUTH), (ne (key 6) prog, E_AUTH)
    , (.le (lit 112) (dlen 5), E_ACCDATA), (hasOne 5 80 4, E_AUTH)
    , (.or (.eq side (lit 0)) (.eq side (lit 1)), E_SIDE), (.not (active 2), E_SIDE), (.not (active 4), E_SIDE) ]
    ++ fresh 1 ++
    [ (ne mk (lit 0), E_STALE), (ne q (lit 0), E_PARAMS), (ne p (lit 0), E_PARAMS), (.le mm (lit BPS), E_PARAMS)
    , (mulF p (lit BPS), E_OVERFLOW), (mulF mk (add (lit BPS) mm), E_OVERFLOW)
    , (.le (mul p (lit BPS)) (mul mk (add (lit BPS) mm)), E_EXEC), (.le (mul mk (sub (lit BPS) mm)) (mul p (lit BPS)), E_EXEC)
    , (.mdFits q p (lit SCALE), E_OVERFLOW), (.mdFits (.mulDiv q p (lit SCALE)) (u64 1 152) (lit BPS), E_OVERFLOW)
    , (.le fee (u64 2 88), E_FUNDS), (.le fee (u64 4 88), E_FUNDS), (.le (add fee fee) (u64 0 96), E_OVERFLOW)
    , (noCarry fee fee, E_OVERFLOW), (noCarry (u64 1 184) (add fee fee), E_OVERFLOW), (noCarry (u64 0 104) (add fee fee), E_OVERFLOW)
    , (noCarry (u64 1 208) q, E_OVERFLOW), (noCarry (u64 1 216) q, E_OVERFLOW)
    , (.mdFits q nDiff (lit SCALE), E_OVERFLOW), (.mdFits q mk (lit SCALE), E_OVERFLOW)
    , (.mdFits (.mulDiv q mk (lit SCALE)) (u64 1 128) (lit BPS), E_OVERFLOW)
    , (noCarry (sub (u64 2 88) fee) (nGain tLong), E_OVERFLOW), (noCarry (nLoss tLong) nIm, E_OVERFLOW)
    , (noCarry (sub (u64 4 88) fee) (nGain (.not tLong)), E_OVERFLOW), (noCarry (nLoss (.not tLong)) nIm, E_OVERFLOW)
    , (nCovers 2 tLong, E_MARGIN), (nCovers 4 (.not tLong), E_MARGIN) ]
  effs :=
    [ .put 2 88 8 (sub (u64 2 88) fee), .put 4 88 8 (sub (u64 4 88) fee)
    , .put 2 144 1 (lit 1), .put 2 145 1 side, .put 2 160 32 (key 1), .put 2 192 8 q, .put 2 200 8 p
    , .put 4 144 1 (lit 1), .put 4 145 1 (sub (lit 1) side), .put 4 160 32 (key 1), .put 4 192 8 q, .put 4 200 8 p
    , .put 1 184 8 (add (u64 1 184) (add fee fee)), .put 0 104 8 (add (u64 0 104) (add fee fee))
    , .put 0 96 8 (sub (u64 0 96) (add fee fee)), .put 1 208 8 (add (u64 1 208) q), .put 1 216 8 (add (u64 1 216) q) ]

/-! WithdrawCollateral, FAITHFUL to the shipped op 7 (perc-showcase CoreOps.wcPre / legsFresh / wcPost / coreDebit with
Global.legMktC = CoreLiq.legMktFresh, rl = true). Accounts: 0 dex (W), 1 portfolio (W), 2 owner (S), 3 destTok, 4 mint,
5 vaultPda, 6 tokProg, then the open legs' markets (found by key among the trailing accounts). Data [7, amount u64].
Portfolio header: lockedMm @16, dex @24, owner @56, capital @88, totalIm @104; leg j @144 + 104 j: active @0, side @1
(0 flat, 1 long), bankrupt @2, postOr @3, market @16, rawBasis @48, entryK @56, cachedMm @72, cachedIm @80,
lastRefreshSlot @88, lockedMm @96. Market: mark @80, lastOracleSlot @88, im @128, mm @136, oi @208 / 216, raw basis
@224 / 232, K @256 / 264, minMm @296. Dex: decimals u8 @6, quoteMint @8, vaultPda @40. -/
def E_STALELEG := 122
def E_TOKPROG := 120
def E_MINTMM := 112
def E_VAULTMM := 113
def TOKEN := 0xa900ff7e85f58c3a91375b5fed85b41cac79ebce46e1cbd993a165d7e1f6dd06
def TOKEN22 := 0xfc8ba1d828f9bdfe270db9834dfc1ab6dacd6ce4bc5d4218de8f75eee1f6dd06
namespace W7
def legB (j : Nat) := 144 + 104 * j
def amt := arg 1 8
def cap := u64 1 88
def locked := u64 1 16
def lf (j o w : Nat) := fld 1 (legB j + o) w
def live (j : Nat) := C.and (ne (lf j 0 1) (lit 0)) (ne (lf j 1 1) (lit 0))
def mk (j : Nat) := lf j 16 32
def mf (j o : Nat) := V.kfld (mk j) o 8
def isL (j : Nat) := C.eq (lf j 1 1) (lit 1)
def oi (j : Nat) := V.ite (isL j) (mf j 208) (mf j 216)
def raw (j : Nat) := V.ite (isL j) (mf j 224) (mf j 232)
def kS (j : Nat) := V.ite (isL j) (mf j 256) (mf j 264)
def rawB (j : Nat) := u64 1 (legB j + 48)
/-- `effQtyCeil`, `computeMarginReq`, `adlDustMargin`, `computeMarginWithAdlFloor`, `expM` (CoreRefresh / CoreLiq) -/
def eff (j : Nat) := V.ite (.eq (raw j) (lit 0)) (lit 0) (.ite (.le (raw j) (oi j)) (rawB j) (.mulDivC (rawB j) (oi j) (raw j)))
def effOk (j : Nat) := C.or (.eq (raw j) (lit 0)) (.or (.le (raw j) (oi j)) (.mdcFits (rawB j) (oi j) (raw j)))
def mreq (j : Nat) (bps : V) := V.ite (.eq (eff j) (lit 0)) (lit 0) (.mulDivC (.mulDivC (eff j) (mf j 80) (lit SCALE)) bps (lit BPS))
def mreqOk (j : Nat) (bps : V) := C.or (.eq (eff j) (lit 0))
  (.and (.mdcFits (eff j) (mf j 80) (lit SCALE)) (.mdcFits (.mulDivC (eff j) (mf j 80) (lit SCALE)) bps (lit BPS)))
def dust (j : Nat) := V.ite (.or (.eq (raw j) (lit 0)) (.or (.le (raw j) (oi j)) (.eq (eff j) (lit 0)))) (lit 0)
  (.add (.mulDiv (.sub (eff j) (lit 1)) (lit 1) (lit 2000000)) (lit 1))
def marg (j : Nat) (bps : V) := V.ite (.eq (eff j) (lit 0)) (lit 0)
  (.ite (lt (.add (mreq j bps) (dust j)) (mf j 296)) (mf j 296) (.add (mreq j bps) (dust j)))
def margOk (j : Nat) (bps : V) := C.or (.eq (eff j) (lit 0)) (.and (mreqOk j bps) (.noCarry (mreq j bps) (dust j)))
def expM (j : Nat) (bps : V) := V.ite (.and (lt (lit 0) (rawB j)) (lt (marg j bps) (mf j 296))) (mf j 296) (marg j bps)
def expMOk (j : Nat) (bps : V) := C.and (effOk j) (margOk j bps)
/-- one leg's freshness requires, all guarded by the leg being open -/
def legC (j : Nat) : List (C × Nat) := ([
  (.eq (lf j 88 8) slot, E_STALELEG), (.and (.eq (lf j 2 1) (lit 0)) (.le (lf j 72 8) (lf j 96 8)), E_MARGIN),
  (.inTrail (mk j) 7, E_STALELEG), (.eq (.kowner (mk j)) prog, E_OWNER), (.eq (.klen (mk j)) (lit 464), E_ACCDATA),
  (.eq (.kfld (mk j) 0 4) (lit MARKET), E_MAGIC),
  (.eq (lf j 2 1) (lit 0), E_MARGIN), (.eq (lf j 56 8) (kS j), E_STALELEG),
  (.or (ne (mf j 88) slot) (.eq (lf j 3 1) (lit 1)), E_STALELEG),
  (expMOk j (mf j 136), E_OVERFLOW), (.eq (lf j 72 8) (expM j (mf j 136)), E_STALELEG),
  (expMOk j (mf j 128), E_OVERFLOW), (.eq (lf j 80 8) (expM j (mf j 128)), E_STALELEG) ] : List (C × Nat)).map
  fun ce => (wh (live j) ce.1, ce.2)
end W7
open W7 in
def withdraw7Effs : List E := [ .put 1 88 8 (sub cap amt), .put 0 96 8 (sub (u64 0 96) amt), .put 0 88 8 (sub (u64 0 88) amt) ]
open W7 in
def withdraw7 : H where
  checks :=
    [ (nAccsGe 7, E_KEYS), (nodup 7, E_ALIAS), (.le (lit 9) ixlen, E_IXDATA), (signer 2, E_SIG), (writable 0, E_ACCDATA)
    , (writable 1, E_ACCDATA), (owned 0, E_OWNER), (.eq (dlen 0) (lit 136), E_ACCDATA), (magic 0 DEX, E_MAGIC)
    , (owned 1, E_OWNER), (.eq (dlen 1) (lit 976), E_ACCDATA), (magic 1 PFL, E_MAGIC), (hasOne 1 24 0, E_DEXMM)
    , (hasOne 1 56 2, E_OWNERMM), (.or (.eq (key 6) (lit TOKEN)) (.eq (key 6) (lit TOKEN22)), E_TOKPROG)
    , (hasOne 0 8 4, E_MINTMM), (hasOne 0 40 5, E_VAULTMM), (.eq (owner 4) (key 6), E_TOKPROG), (.eq (owner 5) (key 6), E_TOKPROG)
    , (ne (key 3) (key 5), E_ALIAS), (lt (lit 0) amt, E_PARAMS) ]
    ++ legC 0 ++ legC 1 ++ legC 2 ++ legC 3 ++ legC 4 ++ legC 5 ++ legC 6 ++ legC 7 ++
    [ (.le amt cap, E_FUNDS), (noCarry (sub cap amt) locked, E_OVERFLOW), (.le (u64 1 104) (add (sub cap amt) locked), E_MARGIN)
    , (.le amt (u64 0 96), E_OVERFLOW), (.le amt (u64 0 88), E_OVERFLOW) ]
  effs := withdraw7Effs
  cpi := some (.eq (lit 0) (lit 0), 6, [5, 4, 3, 5], 10, [(0, 1, lit 12), (1, 8, amt), (9, 1, fld 0 6 1)])

/-- the entry: dispatch on the instruction's first byte -/
def core (Wd : World) (ix : Ix) (db : Db) : Except Nat Db :=
  if ix.data.size < 1 then .error E_IXDATA else
  match rd ix.data 0 1 with
  | 1 => run Wd deposit ix db
  | 4 => run Wd oracle ix db
  | 7 => run Wd withdraw7 ix db
  | 12 => run Wd liquidate ix db
  | 23 => run Wd trade ix db
  | _ => .error E_INSTR

end Impl
