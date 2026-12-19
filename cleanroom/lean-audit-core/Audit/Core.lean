import Impl.Core
/-! THE CORE SLICE'S USER PROMISES: statements only, in plain natural-number arithmetic (no u64 wrapping). `p` is Core's
program id, `W` the other programs (any behaviour within the runtime ownership rule). NAMED TRUST: the market's oracle
authority (its price, within the clamp) and the matcher program (its quote speaks for its LP portfolio). -/
namespace Audit
open Svm Impl

def opOf (ix : Ix) : Nat := rd ix.data 0 1
def u64At (a : Acct) (o : Nat) : Nat := rd a.data o 8
def keyAt (a : Acct) (o : Nat) : Key := BitVec.ofNat 256 (rd a.data o 32)
def isDexA (p : Key) (a : Acct) : Prop := a.owner = p ∧ a.data.size = 136 ∧ rd a.data 0 4 = DEX
def isPflA (p : Key) (a : Acct) : Prop := a.owner = p ∧ a.data.size = 976 ∧ rd a.data 0 4 = PFL
def okRun (W : World) (p : Key) (ix : Ix) (db post : Db) : Prop := ix.prog = p ∧ core W ix db = .ok post

/-! A portfolio's leg at price `px` (market account `m` for the rates): notional, PnL, equity test. -/
def act (a : Acct) : Prop := rd a.data 144 1 = 1
def qtyOf (a : Acct) : Nat := u64At a 192
def entOf (a : Acct) : Nat := u64At a 200
def capOf (a : Acct) : Nat := u64At a 88
def pnlL (q e px : Nat) : Nat := q * (if e ≤ px then px - e else e - px) / SCALE
/-- a leg (active flag, side, qty, entry) gains at `px` when the price moved its way -/
def gainL (ac sd q e px : Nat) : Nat := if ac = 1 ∧ ((sd = 0 ∧ e ≤ px) ∨ (sd ≠ 0 ∧ ¬ e ≤ px)) then pnlL q e px else 0
def lossL (ac sd q e px : Nat) : Nat := if ac = 1 ∧ ¬ ((sd = 0 ∧ e ≤ px) ∨ (sd ≠ 0 ∧ ¬ e ≤ px)) then pnlL q e px else 0
def notlL (ac q px : Nat) : Nat := if ac = 1 then q * px / SCALE else 0
def gainOf (a : Acct) (px : Nat) : Nat := gainL (rd a.data 144 1) (rd a.data 145 1) (qtyOf a) (entOf a) px
def lossOf (a : Acct) (px : Nat) : Nat := lossL (rd a.data 144 1) (rd a.data 145 1) (qtyOf a) (entOf a) px
def notl (a : Acct) (px : Nat) : Nat := notlL (rd a.data 144 1) (qtyOf a) px
/-- capital plus gain covers loss plus the requirement (rate at market offset `o`: 128 initial, 136 maintenance) -/
def Covers (a m : Acct) (o px : Nat) : Prop := lossOf a px + notl a px * u64At m o / BPS ≤ capOf a + gainOf a px
def markOf (m : Acct) : Nat := u64At m 80
def FreshAt (m : Acct) (slot : Nat) : Prop := slot ≤ u64At m 88 + u64At m 112

/-! (a) THE BOOKS BALANCE: every Dex's vault balance covers its total capital plus total insurance, on every trace; and
each instruction moves the vault balance by exactly the capital + insurance it adds or removes. -/
def Books (p : Key) (db : Db) : Prop := ∀ d, isDexA p (db d) → u64At (db d) 96 + u64At (db d) 104 ≤ u64At (db d) 88
def BooksTrace (W : World) (p : Key) : Prop := ∀ db post, Books p db → Reach W p (core W) db post → Books p post
def BooksExact (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post → opOf ix ≠ 4 →
  u64At (post (ix.key 0)) 88 + u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104
    = u64At (db (ix.key 0)) 88 + u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104

/-! (a') THE CAPITAL LEDGER: per Dex, the capitals of its portfolios sum to at most its totalCapital, on every trace. -/
def CapLedger (p : Key) (db : Db) : Prop := ∀ d, isDexA p (db d) → ∀ fs : List Key, fs.Nodup →
  (∀ f ∈ fs, isPflA p (db f) ∧ keyAt (db f) 24 = d) → (fs.map fun f => capOf (db f)).sum ≤ u64At (db d) 96
def CapTrace (W : World) (p : Key) : Prop := ∀ db post, CapLedger p db → Reach W p (core W) db post → CapLedger p post
/-- the capital ledger counting each portfolio's locked margin (header lockedMm @16) with its capital: what the Dex's
totalCapital owes its portfolios (RefreshLeg and the bankrupt settle move amounts between the two) -/
def CapLockLedger (p : Key) (db : Db) : Prop := ∀ d, isDexA p (db d) → ∀ fs : List Key, fs.Nodup →
  (∀ f ∈ fs, isPflA p (db f) ∧ keyAt (db f) 24 = d) → (fs.map fun f => capOf (db f) + u64At (db f) 16).sum ≤ u64At (db d) 96

/-! (b) WITHDRAW KEEPS INITIAL MARGIN: after a collateral withdrawal the portfolio covers its initial margin at the
market's (fresh) mark, and so its maintenance margin when maintenance <= initial. -/
def WithdrawSafeToy (W : World) (p : Key) : Prop := ∀ ix db post, ix.prog = p → run W withdraw ix db = .ok post →
  let m := post (ix.key 3); let f := post (ix.key 1)
  FreshAt m ix.slot ∧ Covers f m 128 (markOf m) ∧ (u64At m 136 ≤ u64At m 128 → Covers f m 136 (markOf m))

/-! (b, FAITHFUL op 7) the portfolio's initial-margin requirement at the CURRENT marks: per open leg j, Core's
`expM` (ADL-scaled quantity, ceil-ceil notional x rate, ADL dust, the market's floor) on the leg's market. -/
def legB (j : Nat) : Nat := 144 + 104 * j
abbrev legLive (a : Acct) (j : Nat) : Prop := rd a.data (legB j) 1 ≠ 0 ∧ rd a.data (legB j + 1) 1 ≠ 0
def legMkt (db : Db) (a : Acct) (j : Nat) : Acct := db (keyOf (rd a.data (legB j + 16) 32))
def effN (rawB oi raw : Nat) : Nat := if raw = 0 then 0 else if raw ≤ oi then rawB else mulDivC rawB oi raw
def mreqN (eff mark bps : Nat) : Nat := if eff = 0 then 0 else mulDivC (mulDivC eff mark SCALE) bps BPS
def dustN (eff oi raw : Nat) : Nat := if raw = 0 ∨ raw ≤ oi ∨ eff = 0 then 0 else (eff - 1) / 2000000 + 1
def margN (eff oi raw mark bps floor : Nat) : Nat :=
  if eff = 0 then 0 else if mreqN eff mark bps + dustN eff oi raw < floor then floor else mreqN eff mark bps + dustN eff oi raw
def expMN (rawB oi raw mark bps floor : Nat) : Nat :=
  if 0 < rawB ∧ margN (effN rawB oi raw) oi raw mark bps floor < floor then floor else margN (effN rawB oi raw) oi raw mark bps floor
/-- leg j's requirement at market offset `o` (128 initial, 136 maintenance) -/
def legReq (db : Db) (a : Acct) (j o : Nat) : Nat :=
  let m := legMkt db a j; let lg := rd a.data (legB j + 1) 1 = 1
  expMN (u64At a (legB j + 48)) (u64At m (if lg then 208 else 216)) (u64At m (if lg then 224 else 232)) (markOf m) (u64At m o) (u64At m 296)
def sum8 (f : Nat → Nat) : Nat := ((List.range 8).map f).sum
def imReq (db : Db) (a : Acct) : Nat := sum8 fun j => if legLive a j then legReq db a j 128 else 0
/-- the header's totalIm covers its open legs' cached IM (kept by the ops that write legs: the ledger op 7 relies on) -/
def HeaderLedger (a : Acct) : Prop := (sum8 fun j => if legLive a j then u64At a (legB j + 80) else 0) ≤ u64At a 104
def WithdrawSafe7 (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post → opOf ix = 7 →
  HeaderLedger (db (ix.key 1)) → imReq post (post (ix.key 1)) ≤ capOf (post (ix.key 1)) + u64At (post (ix.key 1)) 16

/-! (c) LIQUIDATION ONLY BELOW MAINTENANCE, and it closes the leg; the books stay balanced (a). -/
def LiqSafe (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post → opOf ix = 12 →
  let m := db (ix.key 1); let f := db (ix.key 2)
  FreshAt m ix.slot ∧ act f ∧ ¬ Covers f m 136 (markOf m) ∧ ¬ act (post (ix.key 2))

/-! (c') SOLVENCY AROUND A LIQUIDATION (the toy liquidation): over any nodup list `fs` of portfolios, the slack
vault balance + their losses - their (capital + gains) at the market's mark moves by exactly the liquidation fee when the
liquidated account's equity covers loss + fee, and by its (negative or small) equity minus its loss otherwise: the
bankrupt branch lowers the slack by the shortfall, which nothing in the toy covers. -/
def claim (a m : Acct) : Nat := capOf a + gainOf a (markOf m)
def owes (a m : Acct) : Nat := lossOf a (markOf m)
def slack (db : Db) (d m : Key) (fs : List Key) : Int :=
  (u64At (db d) 88 : Int) + ((fs.map fun f => owes (db f) (db m)).sum : Int) - ((fs.map fun f => claim (db f) (db m)).sum : Int)
def LiqSlack (W : World) (p : Key) : Prop := ∀ ix db post (fs : List Key), okRun W p ix db post → opOf ix = 12 → fs.Nodup →
  ix.key 2 ∈ fs → (∀ f ∈ fs, isPflA p (db f)) →
  let f := db (ix.key 2); let m := db (ix.key 1); let fee := notl f (markOf m) * u64At m 144 / BPS
  slack post (ix.key 0) (ix.key 1) fs = slack db (ix.key 0) (ix.key 1) fs +
    (if owes f m + fee ≤ claim f m then (fee : Int) else (claim f m : Int) - (owes f m : Int))

/-! (d) OWNER-ONLY: a portfolio whose bytes change was signed for by its stored owner, or it is the LP side of a trade
whose matcher ctx (owned by another program, naming this portfolio) it names, or it was liquidated below maintenance. -/
def OwnerOnly (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post →
  ∀ k, isPflA p (db k) → (post k).data ≠ (db k).data →
    ix.signs (keyAt (db k) 56) ∨
    (opOf ix = 23 ∧ (db (keyAt (db k) 112)).owner ≠ p ∧ keyAt (db (keyAt (db k) 112)) 80 = k) ∨
    (opOf ix = 12 ∧ ¬ Covers (db k) (db (ix.key 1)) 136 (markOf (db (ix.key 1))))

/-! (e) ORACLE: trades and liquidations use a fresh mark; a trade's price is within maxMoveBps of it and is the price the
legs record; only the market's oracle authority moves the mark, within the same clamp. -/
def OracleOk (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post →
  (opOf ix = 12 ∨ opOf ix = 23 → FreshAt (db (ix.key 1)) ix.slot ∧ markOf (db (ix.key 1)) ≠ 0) ∧
  (opOf ix = 23 → let m := db (ix.key 1); let px := u64At (db (ix.key 5)) 16
    u64At m 160 ≤ BPS ∧ px * BPS ≤ markOf m * (BPS + u64At m 160) ∧ markOf m * (BPS - u64At m 160) ≤ px * BPS ∧
    entOf (post (ix.key 2)) = px ∧ entOf (post (ix.key 4)) = px) ∧
  (opOf ix = 4 → let m := db (ix.key 0); let px := u64At (post (ix.key 0)) 80
    ix.signs (keyAt m 48) ∧ (markOf m ≠ 0 → px * BPS ≤ markOf m * (BPS + u64At m 160) ∧ markOf m * (BPS - u64At m 160) ≤ px * BPS))

/-! (f) THE MARGIN BUFFER (a statement about the margin rule itself, not about one handler; the non-linear test): a long
leg covering its initial margin at `p1` still covers maintenance at a lower `p2`, when the move's PnL (plus 2 for the
roundings) fits in the gap between the two requirements at `p1`. -/
def MarginBuffer : Prop := ∀ (a m : Acct) (p1 p2 : Nat), act a → rd a.data 145 1 = 0 → p2 ≤ p1 → u64At m 136 ≤ u64At m 128 →
  qtyOf a * (p1 - p2) / SCALE + 2 + notl a p1 * u64At m 136 / BPS ≤ notl a p1 * u64At m 128 / BPS →
  Covers a m 128 p1 → Covers a m 136 p2

def CorePromises (W : World) (p : Key) : Prop :=
  BooksTrace W p ∧ CapTrace W p ∧ BooksExact W p ∧ WithdrawSafe7 W p ∧ LiqSafe W p ∧ LiqSlack W p ∧ OwnerOnly W p ∧ OracleOk W p

/-! NON-VACUITY: each promise's premises happen. -/
def NV : Prop :=
  (∃ W p db post, Books p db ∧ Reach W p (core W) db post ∧ ∃ d, isDexA p (db d) ∧ u64At (post d) 96 ≠ u64At (db d) 96) ∧
  (∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 7 ∧ act (db (ix.key 1)) ∧ capOf (post (ix.key 1)) < capOf (db (ix.key 1))) ∧
  (∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 12) ∧
  (∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 23 ∧ act (post (ix.key 4)) ∧ ¬ act (db (ix.key 4))) ∧
  (∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 4 ∧ markOf (post (ix.key 0)) ≠ markOf (db (ix.key 0))) ∧
  (∃ (a m : Acct) (p1 p2 : Nat), act a ∧ rd a.data 145 1 = 0 ∧ p2 < p1 ∧ u64At m 136 ≤ u64At m 128 ∧
    qtyOf a * (p1 - p2) / SCALE + 2 + notl a p1 * u64At m 136 / BPS ≤ notl a p1 * u64At m 128 / BPS ∧ Covers a m 128 p1)

/-! THE GAP, AS A THEOREM: in the toy liquidation the slack can go negative (a solvent state turns insolvent): the
bankrupt branch has no cover for the shortfall (Core's ADL / bad-debt buffer / fronting are not in the slice). -/
def SolvencyBreaks : Prop := ∃ (W : World) (p : Key) (ix : Ix) (db post : Db) (fs : List Key), okRun W p ix db post ∧ opOf ix = 12 ∧ fs.Nodup ∧
  (∀ f ∈ fs, isPflA p (db f)) ∧ 0 ≤ slack db (ix.key 0) (ix.key 1) fs ∧ slack post (ix.key 0) (ix.key 1) fs < 0

def AuditAll : Prop := (∀ W p, CorePromises W p) ∧ (∀ W p, WithdrawSafeToy W p) ∧ MarginBuffer ∧ NV ∧ SolvencyBreaks

end Audit
