import Svm.Core
/-! THE INSURANCE PROGRAM, declared at byte level: Deposit (1), Withdraw (2), CloseReceipt (3), RequestWithdraw (4),
CancelWithdraw (5), InitPool (0), in the shipped check order (first-error codes are ABI).
Pool (>= 168 bytes): magic u32 @0, kind u8 @5, cooldown @8, total shares @16, percolator prog @24, dex @56, market @88,
mint @120, withdraw delay @152, market id @160. Receipt (136 bytes): magic u32 @0, bucket u32 @4, shares @8, pool @16,
owner @48, start slot @80, pending @88, unlock @96, last slot @104, request slot @112, exit cap @120, min shares @128. -/
namespace Impl
open Svm V C

def E_IXDATA := 12884901888
def E_ACCDATA := 17179869184
def E_SIG := 34359738368
def E_KEYS := 47244640256
def E_OWNER := 77309411328
def E_OVERFLOW := 103079215104
def E_MAGIC := 100
def E_PARAMS := 103
def E_FUNDS := 108
def E_ALIAS := 109
def E_OWNERMM := 111
def E_NONZERO := 119
def E_INSTR := 123
def E_MKTMM := 502
def E_POOLMM := 504
def E_SHARES := 509
def E_PENDING := 514
def E_INCORRECT_PROGRAM := 30064771072
def E_ALREADY_INIT := 38654705664
/-- the program faults (ProgramFailedToComplete) -/
def E_FAULT := 446676598784
/-- the System program's transfer from an account that is not a plain system account (code not checked against an ELF) -/
def E_SYS_FROM := 8589934592
def DEX := 1480934480
def POOL := 1347636809
def RECPT := 1381191241
def CLOSED := 1145389380
def MARKET := 1347701581
def TOKEN := 0xa900ff7e85f58c3a91375b5fed85b41cac79ebce46e1cbd993a165d7e1f6dd06
def TOKEN22 := 0xfc8ba1d828f9bdfe270db9834dfc1ab6dacd6ce4bc5d4218de8f75eee1f6dd06
def UM := 18446744073709551615

def u64 (i o : Nat) := fld i o 8
def ne (a b : V) := C.not (.eq a b)
def lt (a b : V) := C.not (.le b a)
def wh (g c : C) := C.or (.not g) c
def owned (i : Nat) := C.eq (owner i) prog
def lenGe (i n : Nat) := C.le (lit n) (dlen i)
def magic (i m : Nat) := C.eq (fld i 0 4) (lit m)
def hasOne (i o j : Nat) := C.eq (fld i o 32) (key j)
def tokenOk := C.or (.eq (key 8) (lit TOKEN)) (.eq (key 8) (lit TOKEN22))
/-- pool kind byte (0 when the pool account is missing or short) -/
def kind := V.ite (.and (nAccsGe 1) (lt (lit 5) (dlen 0))) (fld 0 5 1) (lit 0)
/-- I + F saturated at u64::MAX -/
def sat (a b : V) := V.ite (lt (sub (lit UM) b) a) (lit UM) (add a b)
/-- the receipt's 17 words, zeroed when `g` -/
def zero17 (i : Nat) (g : C) : List E := (List.range 17).map fun j => .put i (8 * j) 8 (.ite g (lit 0) (u64 i (8 * j)))
def coreMetas (sg : Nat) := [3, 4, sg, 5, 6, 7, 8]

/-! Deposit. Accounts: 0 pool (W), 1 receipt (W), 2 owner (S), 3 dex (W), 4 mkt (W), 5 srcTok (W), 6 mint, 7 vault (W),
8 tokProg, 9 percProg. Data [1, amount u64 (, minShares u64)]. -/
namespace Dep
def amt := arg 1 8
def minSh := V.ite (.le (lit 17) ixlen) (arg 9 8) (lit 0)
def I := u64 4 184
def F := u64 4 360
def S := u64 0 16
def k0 := C.eq kind (lit 0)
def nav := V.ite k0 (sat I F) (u64 4 400)
def cap := mulDiv (sat I F) (fld 4 6 2) (lit 10000)
def first := C.eq S (lit 0)
def halfB := C.and k0 (lt (sub (lit UM) F) I)
def den := add (add (half I) (half F)) (.ite (.or (.eq (odd I) (lit 1)) (.eq (odd F) (lit 1))) (lit 1) (lit 0))
def mA := V.ite halfB (half amt) amt
def mD := V.ite halfB den nav
def minted := V.ite first (sub amt (lit 1000)) (mulDiv mA S mD)
def newTot := V.ite first (add nav amt) (add S minted)
def fresh := C.eq (fld 1 0 4) (lit 0)
def old := V.ite fresh (lit 0) (u64 1 8)
def oldMin := V.ite fresh (lit 0) (u64 1 128)
def newSh := add old minted
def newMin := V.ite (.eq old (lit 0)) newSh (.ite (.le oldMin newSh) oldMin newSh)
end Dep
open Dep in
def deposit : H where
  checks :=
    [ (.and (nAccsGe 10) (.or (.eq ixlen (lit 9)) (.le (lit 17) ixlen)), E_IXDATA), (nodup 10, E_ALIAS)
    , (writable 0, E_ACCDATA), (writable 1, E_ACCDATA), (signer 2, E_SIG)
    , (writable 3, E_ACCDATA), (writable 4, E_ACCDATA), (writable 5, E_ACCDATA), (writable 7, E_ACCDATA)
    , (owned 0, E_OWNER), (lenGe 0 168, E_ACCDATA), (magic 0 POOL, E_MAGIC), (tokenOk, 120)
    , (ne amt (lit 0), E_PARAMS)
    , (hasOne 0 24 9, 500), (hasOne 0 56 3, 501), (hasOne 0 88 4, E_MKTMM), (hasOne 0 120 6, 503)
    , (.eq (owner 4) (key 9), E_OWNER), (lenGe 4 464, E_ACCDATA), (magic 4 MARKET, E_MAGIC)
    , (.eq (u64 0 160) (u64 4 8), 110), (.eq (fld 4 4 1) (lit 0), 101)
    , (wh k0 (mdFits (sat I F) (fld 4 6 2) (lit 10000)), E_OVERFLOW), (wh k0 (.le F cap), E_PARAMS)
    , (owned 1, E_OWNER), (.eq (dlen 1) (lit 136), E_ACCDATA)
    , (wh first (lt (lit 1000) amt), E_PARAMS), (wh first (noCarry nav amt), E_OVERFLOW)
    , (wh (.not first) (ne nav (lit 0)), 508), (wh (.not first) (mdFits mA S mD), E_OVERFLOW)
    , (wh (.not first) (ne minted (lit 0)), E_PARAMS), (wh (.not first) (noCarry S minted), E_OVERFLOW)
    , (.le minSh minted, 510)
    , (wh fresh (signer 1), E_SIG)
    , (wh (.not fresh) (magic 1 RECPT), E_MAGIC), (wh (.not fresh) (hasOne 1 16 0), E_POOLMM)
    , (wh (.not fresh) (hasOne 1 48 2), E_OWNERMM)
    , (noCarry old minted, E_OVERFLOW) ]
  effs := zero17 1 fresh ++
    [ .put 1 0 4 (lit RECPT), .put 1 16 32 (key 0), .put 1 48 32 (key 2)
    , .put 0 16 8 newTot, .put 1 8 8 newSh, .put 1 4 4 (half (half (half (half slot))))
    , .put 1 80 8 slot, .put 1 104 8 slot, .put 1 128 8 newMin ]
  cpi := some (.eq (lit 0) (lit 0), 9, coreMetas 2, 9, [(0, 1, .ite k0 (lit 8) (lit 24)), (1, 8, amt)])

/-! Withdraw. Accounts: 0 pool (W), 1 receipt (W), 2 owner (S), 3 dex, 4 mkt, 5 destTok, 6 mint, 7 vault, 8 tokProg,
9 percProg. Data [2, burn u64 (, minPayout u64)]. -/
namespace Wd
def burn := arg 1 8
def minPay := V.ite (.eq ixlen (lit 17)) (arg 9 8) (lit 0)
def v := u64 1 8
def S := u64 0 16
def cool := u64 0 8
def delay := u64 0 152
def dly := ne delay (lit 0)
def pend := u64 1 88
def capL := V.ite dly (mulDiv burn (u64 1 120) pend) (lit UM)
def mktOk := C.and (.and (.eq (owner 4) (key 9)) (lenGe 4 464)) (.and (magic 4 MARKET) (.eq (u64 4 8) (u64 0 160)))
def cash := V.ite mktOk (.ite (.eq kind (lit 0)) (u64 4 184) (u64 4 400)) (lit 0)
def live := mulDiv burn cash S
def payout := V.ite (.le live capL) live capL
def paying := lt (lit 0) payout
def newSh := sub v burn
def pend' := sub pend burn
def newMin := V.ite (.eq newSh (lit 0)) (lit 0) (.ite (.le (u64 1 128) newSh) (u64 1 128) newSh)
end Wd
open Wd in
def withdraw : H where
  checks :=
    [ (nAccsGe 10, E_IXDATA), (nodup 10, E_ALIAS), (.le (lit 9) ixlen, E_IXDATA)
    , (writable 0, E_ACCDATA), (writable 1, E_ACCDATA), (signer 2, E_SIG)
    , (owned 0, E_OWNER), (lenGe 0 168, E_ACCDATA), (magic 0 POOL, E_MAGIC)
    , (hasOne 0 24 9, 500), (hasOne 0 56 3, 501), (hasOne 0 88 4, E_MKTMM), (hasOne 0 120 6, 503)
    , (owned 1, E_OWNER), (.eq (dlen 1) (lit 136), E_ACCDATA), (magic 1 RECPT, E_MAGIC)
    , (hasOne 1 16 0, E_POOLMM), (hasOne 1 48 2, E_OWNERMM)
    , (ne burn (lit 0), E_PARAMS), (.le v S, E_NONZERO), (.le burn v, E_FUNDS), (ne S (lit 0), E_NONZERO)
    , (wh (ne cool (lit 0)) (noCarry (u64 1 80) cool), E_OVERFLOW), (wh (ne cool (lit 0)) (.le (add (u64 1 80) cool) slot), 505)
    , (wh dly (ne pend (lit 0)), 511), (wh dly (.le burn pend), 512), (wh dly (.le (u64 1 96) slot), 513)
    , (wh dly (mdFits burn (u64 1 120) pend), E_OVERFLOW)
    , (mdFits burn cash S, E_OVERFLOW), (.le minPay payout, 515)
    , (wh paying (writable 3), E_ACCDATA), (wh paying (writable 4), E_ACCDATA), (wh paying (writable 5), E_ACCDATA)
    , (wh paying (writable 7), E_ACCDATA), (wh paying tokenOk, 120) ]
  effs :=
    [ .put 1 8 8 newSh, .put 1 128 8 newMin, .put 0 16 8 (sub S burn)
    , .put 1 88 8 (.ite dly pend' pend)
    , .put 1 112 8 (.ite (.and dly (.eq pend' (lit 0))) (lit 0) (u64 1 112))
    , .put 1 96 8 (.ite (.and dly (.eq pend' (lit 0))) (lit 0) (u64 1 96))
    , .put 1 120 8 (.ite dly (.ite (.eq pend' (lit 0)) (lit 0) (sub (u64 1 120) capL)) (u64 1 120)) ]
  cpi := some (paying, 9, coreMetas 0, 9, [(0, 1, .ite (.eq kind (lit 0)) (lit 9) (lit 25)), (1, 8, payout)])

/-! CloseReceipt. Accounts: 0 receipt (W), 1 owner (W, S). -/
def close : H where
  checks :=
    [ (nAccsGe 2, E_KEYS), (nodup 2, E_ALIAS), (writable 0, E_ACCDATA), (writable 1, E_ACCDATA), (signer 1, E_SIG)
    , (owned 0, E_OWNER), (.eq (dlen 0) (lit 136), E_ACCDATA), (magic 0 RECPT, E_MAGIC), (hasOne 0 48 1, E_OWNERMM)
    , (.eq (u64 0 8) (lit 0), E_SHARES), (noCarry (lam 1) (lam 0), E_OVERFLOW) ]
  effs := zero17 0 (.eq (lit 0) (lit 0)) ++ [ .put 0 0 4 (lit CLOSED), .lam 1 (add (lam 1) (lam 0)), .lam 0 (lit 0) ]

/-! RequestWithdraw. Accounts: 0 pool, 1 receipt (W), 2 owner (S), 3 mkt. Data [4, shares u64]. -/
namespace Rq
def sh := arg 1 8
def delay := u64 0 152
def S := u64 0 16
def nav := V.ite (.and (.eq (owner 3) (fld 0 24 32)) (lenGe 3 464))
  (.ite (.and (magic 3 MARKET) (.eq (u64 3 8) (u64 0 160))) (.ite (.eq kind (lit 0)) (sat (u64 3 184) (u64 3 360)) (u64 3 400)) (lit 0))
  (lit 0)
end Rq
open Rq in
def request : H where
  checks :=
    [ (nAccsGe 1, E_FAULT), (nAccsGe 4, E_KEYS), (nodup 4, E_ALIAS), (.le (lit 9) ixlen, E_IXDATA), (writable 1, E_ACCDATA), (signer 2, E_SIG)
    , (owned 0, E_OWNER), (lenGe 0 168, E_ACCDATA), (magic 0 POOL, E_MAGIC)
    , (owned 1, E_OWNER), (.eq (dlen 1) (lit 136), E_ACCDATA), (magic 1 RECPT, E_MAGIC)
    , (hasOne 1 16 0, E_POOLMM), (hasOne 1 48 2, E_OWNERMM)
    , (ne sh (lit 0), E_PARAMS), (ne delay (lit 0), E_PARAMS), (hasOne 0 88 3, E_MKTMM), (ne S (lit 0), E_NONZERO)
    , (.le sh (u64 1 8), E_FUNDS), (.eq (u64 1 88) (lit 0), E_PENDING)
    , (mdFits sh nav S, E_OVERFLOW), (noCarry slot delay, E_OVERFLOW) ]
  effs := [ .put 1 88 8 sh, .put 1 112 8 slot, .put 1 96 8 (add slot delay), .put 1 120 8 (mulDiv sh nav S) ]

/-! CancelWithdraw. Accounts: 0 receipt (W), 1 owner (S). -/
def cancel : H where
  checks :=
    [ (nAccsGe 2, E_KEYS), (nodup 2, E_ALIAS), (writable 0, E_ACCDATA), (signer 1, E_SIG)
    , (owned 0, E_OWNER), (.eq (dlen 0) (lit 136), E_ACCDATA), (magic 0 RECPT, E_MAGIC), (hasOne 0 48 1, E_OWNERMM) ]
  effs := [ .put 0 88 8 (lit 0), .put 0 112 8 (lit 0), .put 0 96 8 (lit 0), .put 0 120 8 (lit 0), .put 0 104 8 slot ]

/-! InitPool. Accounts: 0 pool PDA (W), 1 funder (W, S), 2 mkt, 3 dex, 4 mint, 5 percProg, 6 system program.
Data [0, bump u8, cooldown u64, rent u64 (, delay u64 (, kind u8))]. The System program creates the pool (funded to
`rent`), signed by the pool PDA (the seed derivation is not modelled). -/
namespace In
def bump := arg 1 1
def cool := arg 2 8
def rent := arg 10 8
def delay := V.ite (.le (lit 26) ixlen) (arg 18 8) (lit 0)
def knd := V.ite (.le (lit 27) ixlen) (arg 26 1) (lit 0)
def short := lt (lam 0) rent
end In
open In in
def initPool : H where
  checks :=
    [ (nAccsGe 7, E_KEYS), (nodup 7, E_ALIAS), (.le (lit 18) ixlen, E_IXDATA), (signer 1, E_SIG), (writable 0, E_ACCDATA)
    , (writable 1, E_ACCDATA), (.eq (key 6) (lit 0), E_INCORRECT_PROGRAM), (.not (signer 0), E_PARAMS)
    , (.le knd (lit 1), E_PARAMS), (.le cool (lit 1512000), E_PARAMS), (.le delay (lit 1512000), E_PARAMS)
    , (.le (lit 2060160) rent, E_PARAMS), (.eq (owner 0) (key 6), E_ALREADY_INIT), (.eq (dlen 0) (lit 0), E_ALREADY_INIT)
    , (.eq (owner 2) (key 5), E_OWNER), (lenGe 2 464, E_ACCDATA), (magic 2 MARKET, E_MAGIC), (hasOne 2 16 3, 501)
    , (wh (.eq knd (lit 0)) (hasOne 2 368 0), 506), (wh (ne knd (lit 0)) (hasOne 2 408 0), 506)
    , (.eq (owner 3) (key 5), E_OWNER), (lenGe 3 136, E_ACCDATA), (magic 3 DEX, E_MAGIC), (hasOne 3 8 4, 503)
    , (wh short (.eq (owner 1) (lit 0)), E_SYS_FROM), (wh short (.eq (dlen 1) (lit 0)), E_SYS_FROM)
    , (wh short (.le (sub rent (lam 0)) (lam 1)), 1) ]
  effs :=
    [ .lam 1 (.ite short (sub (lam 1) (sub rent (lam 0))) (lam 1)), .lam 0 (.ite short rent (lam 0))
    , .put 0 0 4 (lit POOL), .put 0 4 1 bump, .put 0 5 1 knd, .put 0 8 8 cool, .put 0 152 8 delay, .put 0 160 8 (u64 2 8)
    , .put 0 24 32 (key 5), .put 0 56 32 (key 3), .put 0 88 32 (key 2), .put 0 120 32 (key 4) ]
  create := some (0, 168)

/-- the entry: dispatch on the instruction's first byte -/
def ins (Wd : World) (ix : Ix) (db : Db) : Except Nat Db :=
  if ix.data.size < 1 then .error E_IXDATA else
  match rd ix.data 0 1 with
  | 0 => run Wd initPool ix db
  | 1 => run Wd deposit ix db
  | 2 => run Wd withdraw ix db
  | 3 => run Wd close ix db
  | 4 => run Wd request ix db
  | 5 => run Wd cancel ix db
  | _ => .error E_INSTR

end Impl
