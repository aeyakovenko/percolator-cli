import Impl.Ins
/-! THE INSURANCE MODULE'S USER PROMISES: statements only. `p` is the module's program id, `W` the other programs (any
behaviour within the runtime ownership rule, `Svm.World`). Each promise is over one insurance instruction run
`Impl.ins W ix db = ok post` (op-agnostic) or over every trace (`Svm.Reach`). -/
namespace Audit
open Svm Impl

def opOf (ix : Ix) : Nat := rd ix.data 0 1
def burnOf (ix : Ix) : Nat := rd ix.data 1 8
def sh (a : Acct) : Nat := rd a.data 8 8
def tot (a : Acct) : Nat := rd a.data 16 8
def u64At (a : Acct) (o : Nat) : Nat := rd a.data o 8
def keyAt (a : Acct) (o : Nat) : Key := BitVec.ofNat 256 (rd a.data o 32)
def isPool (p : Key) (a : Acct) : Prop := a.owner = p ∧ 168 ≤ a.data.size ∧ rd a.data 0 4 = POOL
/-- a live receipt of pool `q` -/
abbrev isRec (p q : Key) (a : Acct) : Prop := a.owner = p ∧ a.data.size = 136 ∧ rd a.data 0 4 = RECPT ∧ keyAt a 16 = q
def live (p : Key) (a : Acct) : Prop := isRec p (keyAt a 16) a
def okRun (W : World) (p : Key) (ix : Ix) (db post : Db) : Prop := ix.prog = p ∧ ins W ix db = .ok post

/-! (1) SHARE-SUM: per pool, the live receipts' shares sum to at most the pool total, on every trace. -/
def Ledger (p : Key) (db : Db) : Prop :=
  ∀ q, isPool p (db q) → ∀ rs : List Key, rs.Nodup → (∀ r ∈ rs, isRec p q (db r)) → (rs.map fun r => sh (db r)).sum ≤ tot (db q)
/-- the invariant: the ledger, every pool holds lamports, every live receipt names a pool -/
def Inv (p : Key) (db : Db) : Prop :=
  Ledger p db ∧ (∀ q, isPool p (db q) → 0 < (db q).lamports) ∧ ∀ r q, isRec p q (db r) → isPool p (db q)
def ShareSum (W : World) (p : Key) : Prop := ∀ db post, Inv p db → Reach W p (ins W) db post → Inv p post
/-- (1') from a genesis with no module account, every reachable state satisfies the ledger -/
def Genesis (W : World) (p : Key) : Prop :=
  ∀ db post, (∀ k, (db k).owner ≠ p) → Reach W p (ins W) db post → Ledger p post
/-! (7) INITPOOL establishes the ledger on the new pool: it is a pool with total 0 that no live receipt names. -/
def InitPool (W : World) (p : Key) : Prop := ∀ ix db post, Inv p db → okRun W p ix db post → opOf ix = 0 →
  isPool p (post (ix.key 0)) ∧ tot (post (ix.key 0)) = 0 ∧ ∀ r, ¬ isRec p (ix.key 0) (post r)

/-! (2) CONSERVATION: every module account other than the instruction's accounts 0 / 1 keeps its bytes; on withdraw the
pool total drops by the receipt's drop; on deposit the pool total grows by at least the receipt's (live) growth; only a
deposit raises a live receipt's shares; only a deposit or a withdrawal changes a pool total. -/
def Conservation (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post →
  (∀ k, (db k).owner = p → k ≠ ix.key 0 → k ≠ ix.key 1 → (post k).data = (db k).data) ∧
  (opOf ix = 2 → tot (post (ix.key 0)) + sh (db (ix.key 1)) = tot (db (ix.key 0)) + sh (post (ix.key 1))) ∧
  (opOf ix = 1 → tot (db (ix.key 0)) + sh (post (ix.key 1))
    ≤ tot (post (ix.key 0)) + if isRec p (ix.key 0) (db (ix.key 1)) then sh (db (ix.key 1)) else 0) ∧
  (opOf ix ≠ 1 → ∀ k, live p (db k) → sh (post k) ≤ sh (db k)) ∧
  (opOf ix ≠ 1 → opOf ix ≠ 2 → ∀ k, isPool p (db k) → tot (post k) = tot (db k))

/-! (3) OWNER-ONLY: a live receipt whose bytes change was signed for by its stored owner. -/
def OwnerOnly (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post →
  ∀ k, live p (db k) → (post k).data ≠ (db k).data → ix.signs (keyAt (db k) 48)

/-! (4a) NO DOUBLE CLAIM: a live receipt's shares drop only in a withdraw, by exactly the burn (so burn <= shares). -/
def NoDoubleClaim (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post →
  ∀ k, live p (db k) → sh (post k) < sh (db k) → opOf ix = 2 ∧ sh (db k) = sh (post k) + burnOf ix

/-! (4c) RENT RECLAIMABLE: a receipt that stops being live held no shares, was the closed account 0, and all its
lamports went to its stored owner (account 1). -/
def CloseRent (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post →
  ∀ k, live p (db k) → ¬ live p (post k) → sh (db k) = 0 ∧ k = ix.key 0 ∧ ix.key 1 = keyAt (db k) 48 ∧
    (post (ix.key 1)).lamports = (db (ix.key 1)).lamports + (db k).lamports ∧ (post k).lamports = 0

/-! (5) DELAY: when the receipt's pool has a withdraw delay, a live receipt's shares drop only after its unlock slot and
by at most its pending request. -/
def Delay (W : World) (p : Key) : Prop := ∀ ix db post, okRun W p ix db post →
  ∀ k, live p (db k) → sh (post k) < sh (db k) → u64At (db (keyAt (db k) 16)) 152 ≠ 0 →
    u64At (db k) 96 ≤ ix.slot ∧ sh (db k) - sh (post k) ≤ u64At (db k) 88

/-! (6) LIVENESS, pre-state premises only. A withdrawal instruction for `burnOf ix` shares (the owner signing, the
pool's accounts named, the cooldown passed), and, when the pool has a delay, a matured request covering the burn. -/
def WdBase (p : Key) (ix : Ix) (db : Db) : Prop :=
  let pl := db (ix.key 0); let r := db (ix.key 1)
  ix.prog = p ∧ opOf ix = 2 ∧ ix.data.size = 9 ∧ 10 ≤ ix.keys.size ∧ (∀ i < 10, ∀ j < 10, i ≠ j → ix.key i ≠ ix.key j) ∧
  (∀ i ∈ [0, 1, 3, 4, 5, 7], ix.writable.getD i false = true) ∧ ix.signer.getD 2 false = true ∧
  ((ix.key 8).toNat = TOKEN ∨ (ix.key 8).toNat = TOKEN22) ∧ ix.key 9 ≠ p ∧ isPool p pl ∧ keyAt pl 24 = ix.key 9 ∧
  keyAt pl 56 = ix.key 3 ∧
  keyAt pl 88 = ix.key 4 ∧ keyAt pl 120 = ix.key 6 ∧ isRec p (ix.key 0) r ∧ keyAt r 48 = ix.key 2 ∧
  0 < burnOf ix ∧ burnOf ix ≤ sh r ∧ (u64At pl 8 ≠ 0 → u64At r 80 + u64At pl 8 < 2 ^ 64 ∧ u64At r 80 + u64At pl 8 ≤ ix.slot)
def WdOk (p : Key) (ix : Ix) (db : Db) : Prop := WdBase p ix db ∧ (u64At (db (ix.key 0)) 152 ≠ 0 →
  0 < u64At (db (ix.key 1)) 88 ∧ burnOf ix ≤ u64At (db (ix.key 1)) 88 ∧ u64At (db (ix.key 1)) 96 ≤ ix.slot)
/-- NAMED TRUST ASSUMPTION: Core accepts this withdrawal's exact payout CPI from the state the burn leaves. -/
def CoreAccepts (W : World) (ix : Ix) (db : Db) : Prop := ∀ g t accs n ds, withdraw.cpi = some (g, t, accs, n, ds) →
  ∃ d, (W (ix.key t)).1 (cpiIx ix db t accs n ds) (applyE ix db withdraw.effs db) = .ok d
/-- a request for `burnOf ix` shares on a pool with a delay, with no request pending -/
def ReqOk (p : Key) (ix : Ix) (db : Db) : Prop :=
  let pl := db (ix.key 0); let r := db (ix.key 1)
  ix.prog = p ∧ opOf ix = 4 ∧ 9 ≤ ix.data.size ∧ 4 ≤ ix.keys.size ∧ (∀ i < 4, ∀ j < 4, i ≠ j → ix.key i ≠ ix.key j) ∧
  ix.writable.getD 1 false = true ∧ ix.signer.getD 2 false = true ∧ isPool p pl ∧ keyAt pl 88 = ix.key 3 ∧
  isRec p (ix.key 0) r ∧ keyAt r 48 = ix.key 2 ∧ u64At r 88 = 0 ∧ 0 < burnOf ix ∧ burnOf ix ≤ sh r ∧
  0 < u64At pl 152 ∧ ix.slot + u64At pl 152 < 2 ^ 64

/-- (6a) the withdrawal succeeds -/
def WdLive (W : World) (p : Key) : Prop :=
  ∀ ix db, Ledger p db → WdOk p ix db → CoreAccepts W ix db → ∃ post, ins W ix db = .ok post
/-- (4b) CLAIM WITHOUT A SEPARATE EXIT: on a pool with no delay, the withdrawal needs no prior request -/
def ClaimNoExit (W : World) (p : Key) : Prop :=
  ∀ ix db, Ledger p db → WdBase p ix db → u64At (db (ix.key 0)) 152 = 0 → CoreAccepts W ix db → ∃ post, ins W ix db = .ok post
/-- (6b) THE EXIT EXISTS: the owner's request succeeds, and once its delay has passed, a withdrawal of at most the
requested shares (named on the same pool and receipt) succeeds from the state it leaves -/
def Exit (W : World) (p : Key) : Prop := ∀ ixR db, Ledger p db → ReqOk p ixR db → ∃ db1, ins W ixR db = .ok db1 ∧
  ∀ ixW, WdBase p ixW db → ixW.key 0 = ixR.key 0 → ixW.key 1 = ixR.key 1 → burnOf ixW ≤ burnOf ixR →
    ixR.slot + u64At (db (ixR.key 0)) 152 ≤ ixW.slot → CoreAccepts W ixW db1 → ∃ db2, ins W ixW db1 = .ok db2

/-! NON-VACUITY: each promise's premise is met by a successful run (or a reachable configuration). -/
def NV : Prop :=
  (∃ W p db post, Inv p db ∧ Reach W p (ins W) db post ∧ ∃ q, isPool p (db q) ∧ tot (post q) ≠ tot (db q)) ∧
  (∃ W p ix db post, (∀ k, (db k).owner ≠ p) ∧ okRun W p ix db post ∧ opOf ix = 0 ∧ Reach W p (ins W) db post) ∧
  (∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 2 ∧ tot (post (ix.key 0)) ≠ tot (db (ix.key 0))) ∧
  (∃ W p ix db post, okRun W p ix db post ∧ opOf ix = 1 ∧ tot (post (ix.key 0)) ≠ tot (db (ix.key 0))) ∧
  (∃ W p ix db post, okRun W p ix db post ∧ ∃ k, live p (db k) ∧ (post k).data ≠ (db k).data) ∧
  (∃ W p ix db post, okRun W p ix db post ∧ ∃ k, live p (db k) ∧ sh (post k) < sh (db k) ∧ u64At (db (keyAt (db k) 16)) 152 ≠ 0) ∧
  (∃ W p ix db post, okRun W p ix db post ∧ ∃ k, live p (db k) ∧ ¬ live p (post k)) ∧
  (∃ W p ix db, Ledger p db ∧ WdOk p ix db ∧ u64At (db (ix.key 0)) 152 ≠ 0 ∧ CoreAccepts W ix db) ∧
  (∃ W p ix db, Ledger p db ∧ WdBase p ix db ∧ u64At (db (ix.key 0)) 152 = 0 ∧ u64At (db (ix.key 1)) 88 = 0 ∧ CoreAccepts W ix db) ∧
  (∃ W p ixR ixW db, Ledger p db ∧ ReqOk p ixR db ∧ WdBase p ixW db ∧ ixW.key 0 = ixR.key 0 ∧ ixW.key 1 = ixR.key 1 ∧
    burnOf ixW ≤ burnOf ixR ∧ ixR.slot + u64At (db (ixR.key 0)) 152 ≤ ixW.slot ∧ ∀ d, CoreAccepts W ixW d)

def AllPromises : Prop :=
  (∀ W p, ShareSum W p ∧ Genesis W p ∧ InitPool W p ∧ Conservation W p ∧ OwnerOnly W p ∧ NoDoubleClaim W p ∧
    ClaimNoExit W p ∧ CloseRent W p ∧ Delay W p ∧ WdLive W p ∧ Exit W p) ∧ NV

end Audit
