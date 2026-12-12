/-
  BurnExitSim.lean -- OWN withdrawal simulation for percolator-lean db65e9d (not upstream code).

  Executes the REAL handler functions -- the same `dispatch` definitions that `lean-svm build --certify` compiles to
  percolator.so / oracle_adapter.so / insurance_module.so / oracle_amm_matcher.so / percolator_vault.so -- on
  concrete account states, through lean-svm's own transaction model (`serializeTxWithCpi` -> `dispatch` ->
  `commitTx`), i.e. the same model the TypedMigrationBounty theorems quantify over.

  OUR glue (labelled, not upstream): `cpiExec` below, a VerifyCpiHandler that runs a CPI into one of the five
  programs by re-serializing the callee's accounts from the caller's memory, running the callee's real `dispatch`,
  and writing the callee-writable accounts back (lean-svm's `sysInvokeSignedC` then keeps only the bytes inside
  the Agave write windows). System / SPL-Token CPIs go to lean-svm's `defaultCpiHandler` unchanged.
  The Pyth feed accounts are written directly between transactions (the oracle publishing; an `externalTx` in the
  proof model), exactly as svm-runner does with `set_account`.

  Scenario: setup by a deployer key D (DEX, 2 markets, adapters, 4 pools, vault + AMM ctx). THEN the "burn point":
  from there on every transaction's signer set is asserted to be a subset of the USERS' keys or EMPTY
  (permissionless cranks). Users deposit into portfolio / insurance pool / buffer pool / vault, trade a cross
  position against the vault's AMM, prices move until the cross portfolio is bankrupt on BOTH legs, the feed dies,
  StartWindDown, probe + ClearDeadLeg, ResolveMarket, ClaimResolved, and every user exits everything.
-/
import Percolator.Core.Dispatch
import Percolator.OracleAdapter
import Percolator.InsuranceModule
import Percolator.OracleAmmMatcher
import Percolator.PercolatorVault
import LeanSVM.Verify.World
import LeanSVM.Verify.ChainExt
import LeanSVM.Verify.CryptoPda
import LeanSVM.Verify.UpgradeAuth
open LeanSVM LeanSVM.Verify

namespace BV

/-! ## keys, bytes, PDAs -/
def key (s : String) : Pubkey := bytesToPubkey (LeanSVM.Sha256.hash ("bv-sim:" ++ s).toUTF8.toList)
def tagBytes (s : String) : List UInt8 := s.toUTF8.toList

def findPda (seeds : List (List UInt8)) (prog : Pubkey) : Pubkey × UInt8 := Id.run do
  for i in [0:256] do
    let b : UInt8 := (255 - i).toUInt8
    let d := LeanSVM.Sha256.hash (seeds.foldr (· ++ ·) [] ++ [b] ++ pubkeyToBytes prog ++ pdaMarkerBytes)
    if LeanSVM.Ed25519.isOffCurveBytes d then return (bytesToPubkey d, b)
  return (Pubkey.zero, 0)

def le64 (v : UInt64) : List UInt8 := (List.range 8).map fun i => (v >>> (8 * i).toUInt64).toUInt8
def le32 (v : UInt32) : List UInt8 := (List.range 4).map fun i => (v >>> (8 * i).toUInt32).toUInt8
def le16 (v : UInt16) : List UInt8 := [v.toUInt8, (v >>> 8).toUInt8]
def bytesOf (n : Nat) : ByteArray := ⟨Array.replicate n 0⟩
def setBytes (b : ByteArray) (off : Nat) (xs : List UInt8) : ByteArray := Id.run do
  let mut r := b
  for (x, i) in xs.zip (List.range xs.length) do r := r.set! (off + i) x
  return r
def rdU64 (b : ByteArray) (off : Nat) : UInt64 := byteArrayReadU64 b off
def rdU8 (b : ByteArray) (off : Nat) : UInt8 := b.get! off
def mkData (n : Nat) (parts : List (Nat × List UInt8)) : ByteArray :=
  parts.foldl (fun b (o, xs) => setBytes b o xs) (bytesOf n)

/-! ## programs -/
def PCORE := key "prog:percolator"
def PADP  := key "prog:oracle_adapter"
def PINS  := key "prog:insurance_module"
def PAMM  := key "prog:oracle_amm_matcher"
def PVLT  := key "prog:percolator_vault"
def PYTH  := key "prog:pyth-receiver (feed owner pinned at InitAdapter / InitOracleAmm)"
def LOADER : Pubkey := bpfUpgradeableLoaderProgId

def dispatchOf (p : Pubkey) : Option (Ptr → SolanaM Unit) :=
  if p == PCORE then some Percolator.Core.dispatch
  else if p == PADP then some Percolator.OracleAdapter.dispatch
  else if p == PINS then some Percolator.InsuranceModule.dispatch
  else if p == PAMM then some Percolator.OracleAmmMatcher.dispatch
  else if p == PVLT then some Percolator.PercolatorVault.dispatch
  else none

def progName (p : Pubkey) : String :=
  if p == PCORE then "core" else if p == PADP then "adapter" else if p == PINS then "insurance"
  else if p == PAMM then "amm" else if p == PVLT then "vault" else "?"

/-! ## chain helpers -/
def mkChainFrom (accs : List ChainAcct) (c0 : Chain) : Chain :=
  { accts := fun k => accs.find? (fun a => a.key == k)
    slot := c0.slot, epochStartTimestamp := c0.epochStartTimestamp, epoch := c0.epoch,
    leaderScheduleEpoch := c0.leaderScheduleEpoch, unixTimestamp := c0.unixTimestamp, rent := c0.rent
    keysConsistent := by
      intro k a h
      have := List.find?_some h
      simpa using this }

def readPk (mem : UInt64 → UInt8) (p : UInt64) : Pubkey :=
  ⟨memReadU64 mem p, memReadU64 mem (p + 8), memReadU64 mem (p + 16), memReadU64 mem (p + 24)⟩
def readBA (mem : UInt64 → UInt8) (p : UInt64) (n : Nat) : ByteArray :=
  ⟨(Array.range n).map fun i => mem (p + i.toUInt64)⟩

/-! ### nested-frame side table (OUR glue, sim only)
  lean-svm's `sysInvokeSignedC` keeps, at the CALLER's frame, only the bytes of accounts OWNED BY THE CALLEE
  (`cpiWriteWindowOf`). That is Agave's rule for a callee's OWN writes, but a callee's nested CPI (core -> SPL Token
  inside a vault -> core call) writes SPL-owned accounts, and Agave validates those inside the nested frame. lean-svm
  has no nested frames, so such bytes would be silently dropped. The glue therefore records, per top-level tx, the
  post-state of every callee-writable account the callee does NOT own whose bytes changed in the nested execution;
  later nested frames of the same tx read those records instead of the stale caller memory, and `send` applies them
  to the chain only if the whole top-level tx succeeds. The program code and lean-svm are not modified. -/
abbrev Side := IO.Ref (Array ChainAcct)
@[noinline] unsafe def sideReadImpl (ref : Side) : Array ChainAcct := unsafeBaseIO ref.get
@[implemented_by sideReadImpl] opaque sideRead (ref : Side) : Array ChainAcct
@[noinline] unsafe def sidePushImpl (ref : Side) (xs : List ChainAcct) : Nat :=
  unsafeBaseIO (do ref.modify (fun a => xs.foldl (·.push ·) a); return xs.length + 1)
@[implemented_by sidePushImpl] opaque sidePush (ref : Side) (xs : List ChainAcct) : Nat

/-- OUR CPI glue: run a CPI into one of the five programs with its real `dispatch`. -/
def cpiExec (side : Side) (c : Chain) : Nat → VerifyCpiHandler
  | 0 => defaultCpiHandler
  | fuel + 1 => fun mem inv =>
    let pid := readPk mem inv.progKeyPtr
    match dispatchOf pid with
    | none => defaultCpiHandler mem inv
    | some disp =>
      let metas := decodeCpiMetas mem inv.metasPtr inv.metasLen.toNat
      let infos := inv.infos
      let infoKey (i : CpiAccountInfo) := readPk mem i.keyPtr
      let recs := sideRead side
      let accs : List ChainAcct := infos.foldl (fun acc i =>
        let k := infoKey i
        if acc.any (·.key == k) then acc else
        let fromMem : ChainAcct :=
          ⟨k, readPk mem i.ownerPtr, memReadU64 mem i.lamportsPtr, readBA mem i.dataPtr i.dataLen.toNat, (c.acctOrEmpty k).executable⟩
        acc ++ [(recs.reverse.find? (·.key == k)).getD fromMem]) []
      let cc := mkChainFrom accs c
      let findInfo (k : Pubkey) := infos.find? (fun i => infoKey i == k)
      let tmetas : List TxAccMeta := metas.map fun m =>
        let k := readPk mem m.pubkeyPtr
        ⟨k, m.isWritable && (match findInfo k with | some i => i.isWritable | none => false)⟩
      let signers : List Pubkey := metas.filterMap fun m =>
        if !m.isSigner then none else
        let k := readPk mem m.pubkeyPtr
        match findInfo k with
        | some i => if i.isSigner || cpiSignedBySeeds mem inv.callerProgramId i.keyPtr inv.seedsPtr inv.seedsLen
                    then some k else none
        | none => none
      let ix := readBA mem inv.dataPtr inv.dataLen.toNat
      let s := serializeTxWithCpi cc tmetas signers ix pid (cpiExec side c fuel)
      match disp ACC_MEM_LO s with
      | .err e _ => (if e == 0 then 1 else e, mem)
      | .ok () sp =>
        let cc' := commitTx cc tmetas signers sp
        let regions : List (CpiAccountInfo × ChainAcct) :=
          (infos.filter (·.isWritable)).map fun i => (i, cc'.acctOrEmpty (infoKey i))
        let foreignChanged := regions.filterMap fun (_, post) =>
          let pre := cc.acctOrEmpty post.key
          if pre.owner != pid && (pre.data.data != post.data.data || pre.lamports != post.lamports) then some post else none
        let n := sidePush side foreignChanged
        (if n == 0 then 1 else 0, fun a =>
          match regions.find? (fun (i, acct) =>
              (i.lamportsPtr ≤ a && a < i.lamportsPtr + 8) ||
              (i.dataPtr ≤ a && a < i.dataPtr + acct.data.size.toUInt64) ||
              (i.ownerPtr ≤ a && a < i.ownerPtr + 32)) with
          | some (i, acct) =>
            if i.lamportsPtr ≤ a && a < i.lamportsPtr + 8 then
              (le64 acct.lamports).getD (a - i.lamportsPtr).toNat 0
            else if i.dataPtr ≤ a && a < i.dataPtr + acct.data.size.toUInt64 then
              acct.data.get! (a - i.dataPtr).toNat
            else (pubkeyToBytes acct.owner).getD (a - i.ownerPtr).toNat 0
          | none => mem a)

/-! ## simulation state -/
structure Ix where
  prog : Pubkey
  metas : List TxAccMeta
  data : ByteArray

def w (k : Pubkey) : TxAccMeta := ⟨k, true⟩
def r (k : Pubkey) : TxAccMeta := ⟨k, false⟩

structure St where
  c : Chain
  keys : Array Pubkey := #[]
  names : List (Pubkey × String) := []
  txs : Nat := 0
  afterBurn : Bool := false
  users : List Pubkey := []
  failures : Array String := #[]
  sigLog : Array String := #[]

abbrev SimM := StateT St IO

def nameOf (k : Pubkey) : SimM String := do
  return ((← get).names.find? (·.1 == k)).map (·.2) |>.getD "?"

def normalize : SimM Unit := modify fun st =>
  { st with c := mkChainFrom (st.keys.toList.filterMap st.c.accts) st.c }

def addKey (k : Pubkey) : SimM Unit := modify fun st =>
  if st.keys.contains k then st else { st with keys := st.keys.push k }

def setAcct (a : ChainAcct) (nm : String := "") : SimM Unit := do
  addKey a.key
  modify fun st => { st with c := mkChainFrom ((st.keys.toList.filterMap st.c.accts).filter (·.key != a.key) ++ [a]) st.c,
                             names := if nm == "" then st.names else (a.key, nm) :: st.names }

def acct (k : Pubkey) : SimM ChainAcct := return (← get).c.acctOrEmpty k

def advance (slots : UInt64) : SimM Unit := modify fun st =>
  { st with c := { st.c with slot := st.c.slot + slots, unixTimestamp := st.c.unixTimestamp + (slots * 2) / 5 } }

def say (s : String) : SimM Unit := IO.println s

/-- Send one top-level transaction. After the burn point the signer set must be a subset of the users' keys. -/
def send (label : String) (ix : Ix) (signers : List Pubkey) (expectErr : Bool := false) : SimM Bool := do
  for m in ix.metas do addKey m.key
  let st ← get
  if st.afterBurn && !expectErr then
    for s in signers do
      unless st.users.contains s do
        throw <| IO.userError s!"SIGNER POLICY VIOLATION at '{label}': {← nameOf s} is not a user key"
  let disp := (dispatchOf ix.prog).get!
  let side ← IO.mkRef (#[] : Array ChainAcct)
  let s := serializeTxWithCpi st.c ix.metas signers ix.data ix.prog (cpiExec side st.c 4)
  let signerNames ← signers.mapM nameOf
  match disp ACC_MEM_LO s with
  | .ok () sp =>
    let c0' := commitTx st.c ix.metas signers sp
    let recs ← side.get
    let c' := if recs.isEmpty then c0' else
      let keys := (st.keys.toList ++ recs.toList.map (·.key)).eraseDups
      mkChainFrom (keys.filterMap fun k =>
        match recs.reverse.find? (·.key == k) with
        | some a => some a
        | none => c0'.accts k) c0'
    let phase := if st.afterBurn then "post-burn" else "setup"
    let entry := s!"{phase} | {label} | {progName ix.prog} op {ix.data.get! 0} | signers {signerNames}"
    modify fun st => { st with c := c', txs := st.txs + 1, sigLog := st.sigLog.push entry }
    normalize
    if expectErr then
      modify fun st => { st with failures := st.failures.push s!"{label}: expected an error, got OK" }
      say s!"  !! {label}: expected an error but it SUCCEEDED"
    else say s!"  ok  {label}  [signers: {signerNames}]"
    return true
  | .err e sp =>
    if expectErr then
      say s!"  ok  {label}: refused as expected (error {e})"
    else
      modify fun st => { st with failures := st.failures.push s!"{label}: error {e}" }
      say s!"  !!  {label}: ERROR {e}  logs={sp.logs.take 5}"
    return false

/-- Dry-run a transaction (nothing committed): does it succeed? -/
def probe (ix : Ix) (signers : List Pubkey) : SimM Bool := do
  let st ← get
  let side ← IO.mkRef (#[] : Array ChainAcct)
  let s := serializeTxWithCpi st.c ix.metas signers ix.data ix.prog (cpiExec side st.c 4)
  match (dispatchOf ix.prog).get! ACC_MEM_LO s with
  | .ok () _ => return true
  | .err _ _ => return false

def check (label : String) (b : Bool) (detail : String := "") : SimM Unit := do
  if b then say s!"  CHECK ok   {label} {detail}"
  else
    modify fun st => { st with failures := st.failures.push s!"CHECK {label} {detail}" }
    say s!"  CHECK FAIL {label} {detail}"

end BV

/-! ## instruction builders (ported from svm-runner/src/main.rs, db65e9d) -/
namespace BV
def MINT := key "usdc-mint"
def DEX := key "dex"
def VAULT_SPL := (findPda [tagBytes "dvlt", pubkeyToBytes DEX] PCORE)
def TOK := splTokenProgId
def SYS := systemProgId
def u (n : Nat) : UInt64 := n.toUInt64
def E6 : Nat := 1_000_000

def ixInitDex (payer : Pubkey) : Ix := ⟨PCORE, [w DEX, w payer, r MINT, w VAULT_SPL.1, r TOK, r SYS],
  ⟨#[0, VAULT_SPL.2, 6, 0] ++ (le64 2_039_280).toArray⟩⟩
def ixCreateMarket (mkt oracleAuth creator rewardRecipient insAuth bufAuth : Pubkey) (initPrice im mm liqFee tradeFee
    maxMove maxOi exitWindow maxStale minMm fundingCfg : UInt64) (maxFront : UInt16) : Ix :=
  ⟨PCORE, [w DEX, w mkt, r MINT, r oracleAuth, r creator],
   mkData 187 [(0,[2]), (1, le64 initPrice), (9, le64 im), (17, le64 mm), (25, le64 liqFee), (33, le64 tradeFee),
     (41, le64 maxMove), (49, le64 maxOi), (57, le64 exitWindow), (65, le64 maxStale), (73, le64 minMm),
     (81, pubkeyToBytes rewardRecipient), (113, le64 fundingCfg), (121, le16 maxFront), (123, pubkeyToBytes insAuth),
     (155, pubkeyToBytes bufAuth)]⟩
def ixInitAdapter (adp payer mkt feed : Pubkey) (oracBump : UInt8) (fid : List UInt8) : Ix :=
  ⟨PADP, [w adp, r payer, r PCORE, r mkt, r feed], mkData 60 [(0,[0, oracBump, 1]), (4, le64 60), (12, le64 100), (28, fid)]⟩
def ixCrank (adp mkt feed orac : Pubkey) : Ix := ⟨PADP, [r adp, w mkt, r feed, r orac, r PCORE], ⟨#[1]⟩⟩
def ixInsInitPool (pool payer mkt : Pubkey) (bump : UInt8) (cooldown rent delay : UInt64) (kind : UInt8) : Ix :=
  ⟨PINS, [w pool, w payer, r mkt, r DEX, r MINT, r PCORE, r SYS],
   mkData 27 [(0, [0, bump]), (2, le64 cooldown), (10, le64 rent), (18, le64 delay), (26, [kind])]⟩
def ixInsDeposit (pool rcpt owner mkt src : Pubkey) (amt : UInt64) (fresh : Bool) : Ix :=
  ⟨PINS, [w pool, w rcpt, r owner, w DEX, w mkt, w src, r MINT, w VAULT_SPL.1, r TOK, r PCORE], mkData 9 [(0,[1]), (1, le64 amt)]⟩
def ixInsRequest (pool rcpt owner mkt : Pubkey) (shares : UInt64) : Ix :=
  ⟨PINS, [r pool, w rcpt, r owner, r mkt], mkData 9 [(0,[4]), (1, le64 shares)]⟩
def ixInsWithdraw (pool rcpt owner mkt dst : Pubkey) (burn : UInt64) : Ix :=
  ⟨PINS, [w pool, w rcpt, r owner, w DEX, w mkt, w dst, r MINT, w VAULT_SPL.1, r TOK, r PCORE], mkData 9 [(0,[2]), (1, le64 burn)]⟩
def ixInsClose (rcpt owner : Pubkey) : Ix := ⟨PINS, [w rcpt, w owner], ⟨#[3]⟩⟩
def ixInitPortfolio (pfl owner : Pubkey) : Ix := ⟨PCORE, [w DEX, w pfl, r owner], ⟨#[5]⟩⟩
def ixDeposit (pfl owner tok : Pubkey) (amt : UInt64) : Ix :=
  ⟨PCORE, [w DEX, w pfl, r owner, w tok, r MINT, w VAULT_SPL.1, r TOK], mkData 9 [(0,[6]), (1, le64 amt)]⟩
def ixWithdraw (pfl owner tok : Pubkey) (amt : UInt64) : Ix :=
  ⟨PCORE, [w DEX, w pfl, r owner, w tok, r MINT, w VAULT_SPL.1, r TOK], mkData 9 [(0,[7]), (1, le64 amt)]⟩
def ixTradeAmm (mkt takerPfl taker lpPfl ctx feed : Pubkey) (long : Bool) (qty limit : UInt64) (mode : UInt8 := 0)
    (trailing : List Pubkey := []) : Ix :=
  ⟨PCORE, [w DEX, w takerPfl, r taker, w lpPfl, r PAMM, w ctx, w mkt, r feed] ++ trailing.map r,
   mkData 20 [(0,[23, 1, mode, if long then 1 else 0]), (4, le64 qty), (12, le64 limit)]⟩
def ixRefresh (mkt pfl : Pubkey) (flag : UInt8) : Ix := ⟨PCORE, [w DEX, w mkt, w pfl], ⟨#[10, flag]⟩⟩
def ixClearDeadLeg (mkt pfl : Pubkey) (trailing : List Pubkey := []) : Ix :=
  ⟨PCORE, [w DEX, w mkt, w pfl] ++ trailing.map r, ⟨#[13]⟩⟩
def ixStartWindDown (mkt caller : Pubkey) : Ix := ⟨PCORE, [w mkt, r caller], ⟨#[14]⟩⟩
def ixResolve (mkt : Pubkey) : Ix := ⟨PCORE, [w DEX, w mkt], ⟨#[16]⟩⟩
def ixClaim (mkt pfl : Pubkey) : Ix := ⟨PCORE, [w DEX, w mkt, w pfl], ⟨#[17]⟩⟩
def ixClose (prog acc auth dst : Pubkey) : Ix := ⟨prog, [w acc, r auth, w dst], ⟨#[19]⟩⟩
def ixInitAmm (ctx lpPfl : Pubkey) (mk : List (Pubkey × Pubkey × Pubkey × UInt64 × List UInt8)) : Ix :=
  let hdr := [(0, [0, 0, mk.length.toUInt8]), (4, le64 5), (12, le64 2), (20, le64 7), (28, le64 5), (36, le64 10_000), (44, le64 20_000)]
  let per := (mk.zip (List.range mk.length)).foldl (fun acc ((_, _, _, mid, fid), i) =>
    let o := 64 + i * 80
    acc ++ [(o, [1, 1, 1]), (o + 8, le64 mid), (o + 16, le64 (u (100 * E6))), (o + 24, le64 (u (50 * E6))),
            (o + 32, le64 60), (o + 40, le64 500), (o + 48, fid)]) []
  ⟨PAMM, [w ctx, r lpPfl, r PCORE] ++ (mk.map fun (feed, m, adp, _, _) => [r feed, r m, r adp]).flatten,
   mkData (64 + mk.length * 80) (hdr ++ per)⟩
def ixInitVault (vault payer pvPfl pda feeTok : Pubkey) (bump : UInt8) (lockup cap minDep delay : UInt64) (mids : List UInt64) : Ix :=
  ⟨PVLT, [w vault, r payer, w DEX, w pvPfl, r pda, r feeTok, r PCORE, r PAMM],
   mkData (28 + mids.length * 8 + 8) ([(0, [0, bump, mids.length.toUInt8]), (4, le64 lockup), (12, le64 cap), (20, le64 minDep)] ++
     (mids.zip (List.range mids.length)).map (fun (m, i) => (28 + i * 8, le64 m)) ++ [(28 + mids.length * 8, le64 delay)])⟩
def ixSetVaultMatcher (vault payer pvPfl pda ctx : Pubkey) : Ix :=
  ⟨PVLT, [w vault, r payer, w pvPfl, r pda, r PCORE, r ctx], ⟨#[1]⟩⟩
def ixVaultDeposit (vault rcpt dep tok pvPfl : Pubkey) (amt : UInt64) (mkts : List Pubkey := []) : Ix :=
  ⟨PVLT, [w vault, w rcpt, r dep, w tok, w DEX, w pvPfl, r MINT, w VAULT_SPL.1, r TOK, r PCORE] ++ mkts.map r,
   mkData 9 [(0,[2]), (1, le64 amt)]⟩
def ixVaultRequest (vault rcpt owner pvPfl : Pubkey) (shares : UInt64) (mkts : List Pubkey := []) : Ix :=
  ⟨PVLT, [w vault, w rcpt, r owner, r pvPfl, r PCORE] ++ mkts.map r, mkData 9 [(0,[5]), (1, le64 shares)]⟩
def ixVaultWithdraw (vault rcpt owner dst pvPfl pda : Pubkey) (burn : UInt64) (mkts : List Pubkey := []) : Ix :=
  ⟨PVLT, [w vault, w rcpt, w owner, w dst, w DEX, w pvPfl, r pda, r MINT, w VAULT_SPL.1, r TOK, r PCORE] ++ mkts.map r,
   mkData 9 [(0,[3]), (1, le64 burn)]⟩

def mintData (dec : UInt8) (auth : Pubkey) (supply : UInt64) : ByteArray :=
  mkData 82 [(0, [1,0,0,0]), (4, pubkeyToBytes auth), (36, le64 supply), (44, [dec, 1])]
def tokData (mint owner : Pubkey) (amt : UInt64) : ByteArray :=
  mkData 165 [(0, pubkeyToBytes mint), (32, pubkeyToBytes owner), (64, le64 amt), (108, [1])]
def feedData (fid : List UInt8) (priceE6 : UInt64) (ts slot : UInt64) : ByteArray :=
  mkData 133 [(0, [34, 241, 35, 99, 157, 126, 244, 205]), (40, [1]), (41, fid), (73, le64 priceE6), (81, le64 50_000),
    (89, le32 (0xFFFFFFFA : UInt32)), (93, le64 ts), (125, le64 slot)]
end BV

/-! ## the scenario -/
namespace BV
def D := key "deployer (setup payer; NOT allowed to sign after the burn point)"
def ALICE := key "alice"
def BOB := key "bob"
def CAROL := key "carol"
def DAVE := key "dave"
def ERIN := key "erin"
def FRANK := key "frank (fresh keeper key, no stored role)"
def tokOf (k : Pubkey) : Pubkey := key ("tok:" ++ toString k.w0)
def PFL_A := key "pfl:alice"
def PFL_B := key "pfl:bob"
def VAULT := key "pv-vault"
def PV := findPda [tagBytes "pvlt", pubkeyToBytes VAULT] PVLT
def PV_PFL := key "pv-pfl"
def PV_FEE := key "pv-fee-tok"
def CTX := key "amm-ctx"
def RCPT_E := key "rcpt:erin-vault"
def REWARD_AUTH := key "reward-module auth PDA (reward module not simulated)"
def INS_DELAY : UInt64 := 30
def VLT_DELAY : UInt64 := 30

structure Mkt where
  sym : String
  mkt : Pubkey
  adp : Pubkey
  feed : Pubkey
  fid : List UInt8
  orac : Pubkey × UInt8
  ins : Pubkey × UInt8
  buf : Pubkey × UInt8

def mkMkt (sym : String) (fidByte : UInt8) : Mkt :=
  let mkt := key ("mkt:" ++ sym); let adp := key ("adp:" ++ sym)
  { sym, mkt, adp, feed := key ("feed:" ++ sym), fid := List.replicate 32 fidByte,
    orac := findPda [tagBytes "orac", pubkeyToBytes adp] PADP,
    ins := findPda [tagBytes "ins_pool", pubkeyToBytes mkt, le64 0, le64 INS_DELAY] PINS,
    buf := findPda [tagBytes "buf_pool", pubkeyToBytes mkt, le64 0, le64 INS_DELAY] PINS }
def BTC := mkMkt "BTC" 0x11
def ETH := mkMkt "ETH" 0x22
def MKTS := [BTC, ETH]
def rcptIns (who : String) (m : Mkt) (kind : String) : Pubkey := key s!"rcpt:{who}:{kind}:{m.sym}"

def splAmt (k : Pubkey) : SimM Nat := return (← acct k).splAmount.toNat
def u64At (k : Pubkey) (off : Nat) : SimM Nat := return (rdU64 (← acct k).data off).toNat
def markOf (m : Mkt) : SimM Nat := u64At m.mkt 80

/-- DEX conservation: SPL vault == Dex.vaultBalance == C + I + R + F + B; and total USDC (users + vault) is constant. -/
def conservation (label : String) (supply : Nat) (holders : List Pubkey) : SimM Unit := do
  let spl ← splAmt VAULT_SPL.1
  let vb ← u64At DEX 88
  let sumB ← [96, 104, 112, 120, 128].foldlM (fun s o => return s + (← u64At DEX o)) 0
  let held ← holders.foldlM (fun s h => return s + (← splAmt h)) 0
  check s!"conservation [{label}]" (spl == vb && vb == sumB && held + spl == supply)
    s!"vaultSPL {spl} vaultBalance {vb} C+I+R+F+B {sumB} | users {held} + vault {spl} = {held + spl} (minted {supply}); C {← u64At DEX 96} I {← u64At DEX 104} R {← u64At DEX 112} F {← u64At DEX 120} B {← u64At DEX 128}"

def crankTo (m : Mkt) (price : UInt64) : SimM Unit := do
  let st ← get
  setAcct { key := m.feed, owner := PYTH, lamports := 10_000_000, data := feedData m.fid price st.c.unixTimestamp st.c.slot }
  discard <| send s!"crank {m.sym} -> feed {price.toNat / E6}" (ixCrank m.adp m.mkt m.feed m.orac.1) []

def stepPrices (targets : List (Mkt × Nat)) (maxSteps : Nat := 120) : SimM Unit := do
  for _ in [0:maxSteps] do
    let mut done := true
    advance 1
    for (m, t) in targets do
      let cur ← markOf m
      if cur != t then
        done := false
        crankTo m t.toUInt64
    if done then break
  for (m, t) in targets do
    say s!"  mark {m.sym} = {(← markOf m)} (target {t})"

def main : SimM Unit := do
  let SUPPLY : Nat := 100_000 * E6
  let users := [ALICE, BOB, CAROL, DAVE, ERIN]
  let names := [(D, "D(deployer)"), (ALICE, "alice"), (BOB, "bob"), (CAROL, "carol"), (DAVE, "dave"), (ERIN, "erin"),
    (FRANK, "frank(keeper)"), (VAULT, "vault-acct-keypair"), (CTX, "amm-ctx-keypair"), (BTC.adp, "adp-BTC-keypair"),
    (ETH.adp, "adp-ETH-keypair"), (RCPT_E, "erin-vault-receipt-keypair"), (PFL_A, "alice-pfl-keypair"),
    (PFL_B, "bob-pfl-keypair")]
  let more := [(DEX, "DEX"), (VAULT_SPL.1, "DEX vault (SPL, PDA)"), (MINT, "USDC mint"),
    (PV_PFL, "vault LP portfolio (vault-PDA-owned)"), (PV_FEE, "vault fee token acct"), (VAULT, "PercolatorVault state"),
    (CTX, "OracleAmm ctx"), (RCPT_E, "erin vault receipt"), (tokOf D, "D usdc")] ++
    ([ALICE, BOB, CAROL, DAVE, ERIN].map fun k => (tokOf k, "usdc-acct")) ++
    (MKTS.map fun m => [(m.mkt, s!"market {m.sym}"), (m.adp, s!"adapter cfg {m.sym}"), (m.feed, s!"pyth feed {m.sym}"),
      (m.ins.1, s!"insurance pool {m.sym} (kind 0, PDA)"), (m.buf.1, s!"buffer pool {m.sym} (kind 1, PDA)")]).flatten ++
    ([("carol", "ins"), ("dave", "buf")].map fun (who, kind) =>
      MKTS.map fun m => (rcptIns who m kind, s!"{who} {kind} receipt {m.sym}")).flatten
  modify fun st => { st with names := names ++ more }
  say "== setup (deployer D) =="
  setAcct { key := MINT, owner := TOK, lamports := 1_461_600, data := mintData 6 D (SUPPLY.toUInt64) }
  for p in [PCORE, PADP, PINS, PAMM, PVLT] do
    setAcct { key := p, owner := LOADER, lamports := 1, data := ByteArray.empty, executable := true }
  for p in [TOK, SYS] do setAcct { key := p, owner := LOADER, lamports := 1, data := ByteArray.empty, executable := true }
  setAcct { key := D, owner := SYS, lamports := 100_000_000_000, data := ByteArray.empty }
  setAcct { key := FRANK, owner := SYS, lamports := 1_000_000_000, data := ByteArray.empty }
  -- users' USDC: the whole supply is distributed at setup (D keeps nothing)
  let alloc := [(ALICE, 1_000 * E6), (BOB, 2_000 * E6), (CAROL, 2_000 * E6), (DAVE, 2_000 * E6), (ERIN, 93_000 * E6)]
  for (k, amt) in alloc do
    setAcct { key := k, owner := SYS, lamports := 10_000_000_000, data := ByteArray.empty }
    setAcct { key := tokOf k, owner := TOK, lamports := 2_039_280, data := tokData MINT k amt.toUInt64 }
  let holders := users.map tokOf
  setAcct { key := DEX, owner := PCORE, lamports := 2_000_000, data := bytesOf 136 }
  discard <| send "InitDex" (ixInitDex D) [D]
  for m in MKTS do
    setAcct { key := m.mkt, owner := PCORE, lamports := 5_000_000, data := bytesOf 464 }
    setAcct { key := m.adp, owner := PADP, lamports := 3_000_000, data := bytesOf 312 }
    setAcct { key := m.feed, owner := PYTH, lamports := 10_000_000, data := feedData m.fid (u (100 * E6)) (← get).c.unixTimestamp (← get).c.slot }
    discard <| send s!"CreateMarket {m.sym} (oracleAuth = adapter PDA, insuranceAuth = ins pool PDA, bufferAuth = buffer pool PDA)"
      (ixCreateMarket m.mkt m.orac.1 D REWARD_AUTH m.ins.1 m.buf.1 (u (100 * E6)) 500 250 50 2 30 (u (1_000_000 * E6)) 0 50 (u E6) 0 5000) [D]
    discard <| send s!"InitAdapter {m.sym}" (ixInitAdapter m.adp D m.mkt m.feed m.orac.2 m.fid) [D, m.adp]
    discard <| send s!"InitPool {m.sym} insurance (kind 0)" (ixInsInitPool m.ins.1 D m.mkt m.ins.2 0 3_000_000 INS_DELAY 0) [D]
    discard <| send s!"InitPool {m.sym} buffer (kind 1)" (ixInsInitPool m.buf.1 D m.mkt m.buf.2 0 3_000_000 INS_DELAY 1) [D]
    advance 1
    crankTo m (u (100 * E6))
  let midB ← u64At BTC.mkt 8
  let midE ← u64At ETH.mkt 8
  say s!"  market ids BTC {midB} ETH {midE}; oracleAuth BTC == adapter PDA: {(rdU64 (← acct BTC.mkt).data 48) == BTC.orac.1.w0}"
  -- vault + AMM
  setAcct { key := VAULT, owner := PVLT, lamports := 3_000_000, data := bytesOf 304 }
  setAcct { key := PV_PFL, owner := PCORE, lamports := 7_000_000, data := bytesOf 976 }
  setAcct { key := PV_FEE, owner := TOK, lamports := 2_039_280, data := tokData MINT PV.1 0 }
  discard <| send "InitVault (lockup 15, withdraw delay 30, markets BTC+ETH)"
    (ixInitVault VAULT D PV_PFL PV.1 PV_FEE PV.2 15 (u (1_000_000_000 * E6)) (u E6) VLT_DELAY [u midB, u midE]) [D, VAULT]
  setAcct { key := RCPT_E, owner := PVLT, lamports := 2_000_000, data := bytesOf 152 }
  discard <| send "erin: DepositVault 10,000 (fresh receipt)" (ixVaultDeposit VAULT RCPT_E ERIN (tokOf ERIN) PV_PFL (u (10_000 * E6))) [ERIN, RCPT_E]
  setAcct { key := CTX, owner := PAMM, lamports := 14_000_000, data := bytesOf 1856 }
  discard <| send "InitOracleAmm (ownerless ctx pinned to the vault portfolio)"
    (ixInitAmm CTX PV_PFL [(BTC.feed, BTC.mkt, BTC.adp, u midB, BTC.fid), (ETH.feed, ETH.mkt, ETH.adp, u midE, ETH.fid)]) [D, CTX]
  discard <| send "SetVaultMatcher (one-shot bind)" (ixSetVaultMatcher VAULT D PV_PFL PV.1 CTX) [D, VAULT]
  conservation "after setup" SUPPLY holders
  if (← get).failures.size > 0 then
    say s!"SETUP FAILED: {(← get).failures}"
    return

  say "\n== BURN POINT: from here every signer must be a user key or a fresh keeper key (no D, no setup keypairs) =="
  -- fresh account keypairs users create for themselves count as the users' own keys
  let userOwned := [PFL_A, PFL_B] ++ (["carol", "dave"].map fun who => MKTS.map fun m => [rcptIns who m "ins", rcptIns who m "buf"]).flatten.flatten
  modify fun st => { st with afterBurn := true, users := users ++ [FRANK] ++ userOwned }
  say "== deposits =="
  for m in MKTS do
    for (who, kp, kind, pool) in [("carol", CAROL, "ins", m.ins.1), ("dave", DAVE, "buf", m.buf.1)] do
      let rc := rcptIns who m kind
      setAcct { key := rc, owner := PINS, lamports := 1_900_000, data := bytesOf 136 } s!"{who}-{kind}-{m.sym}-receipt-keypair"
      discard <| send s!"{who}: {kind} pool {m.sym} Deposit 300" (ixInsDeposit pool rc kp m.mkt (tokOf kp) (u (300 * E6)) true) [kp, rc]
  for (who, kp, pfl, amt) in [("alice", ALICE, PFL_A, 100), ("bob", BOB, PFL_B, 500)] do
    setAcct { key := pfl, owner := PCORE, lamports := 7_700_000, data := bytesOf 976 }
    discard <| send s!"{who}: InitPortfolio" (ixInitPortfolio pfl kp) [kp, pfl]
    discard <| send s!"{who}: DepositCollateral {amt}" (ixDeposit pfl kp (tokOf kp) (u (amt * E6))) [kp]
  conservation "after deposits" SUPPLY holders
  say "== trades against the vault's AMM =="
  advance 1
  for m in MKTS do crankTo m (u (100 * E6))
  discard <| send "alice: long 9 BTC vs AMM" (ixTradeAmm BTC.mkt PFL_A ALICE PV_PFL CTX BTC.feed true (u (9 * E6)) (u (102 * E6))) [ALICE]
  discard <| send "alice: short 9 ETH vs AMM (cross portfolio)" (ixTradeAmm ETH.mkt PFL_A ALICE PV_PFL CTX ETH.feed false (u (9 * E6)) (u (98 * E6)) 0 [BTC.mkt]) [ALICE]
  discard <| send "bob: short 5 BTC vs AMM (mode 4: the AMM reduces its inventory)" (ixTradeAmm BTC.mkt PFL_B BOB PV_PFL CTX BTC.feed false (u (5 * E6)) (u (98 * E6)) 4) [BOB]
  say s!"  alice capital {← u64At PFL_A 88} lockedMm {← u64At PFL_A 16}; bob capital {← u64At PFL_B 88}; vault pfl capital {← u64At PV_PFL 88}"
  conservation "after trades" SUPPLY holders
  say "== prices: BTC -12%, ETH +12% (the cross portfolio goes bankrupt on BOTH legs; no liquidator runs) =="
  stepPrices [(BTC, 88 * E6), (ETH, 112 * E6)]
  conservation "after the move" SUPPLY holders
  say "== negative checks: the setup keys have no power over funds (each MUST be refused) =="
  let ixVaultXfer (op : UInt8) (m : Mkt) (auth dst : Pubkey) : Ix :=
    ⟨PCORE, [w DEX, w m.mkt, r auth, w dst, r MINT, w VAULT_SPL.1, r TOK], mkData 9 [(0,[op]), (1, le64 1_000_000)]⟩
  setAcct { key := tokOf D, owner := TOK, lamports := 2_039_280, data := tokData MINT D 0 }
  discard <| send "D (deployer) core WithdrawInsurance op 9 on BTC (insuranceAuth is the pool PDA)" (ixVaultXfer 9 BTC D (tokOf D)) [D] (expectErr := true)
  discard <| send "D (deployer) core WithdrawBuffer op 25 on BTC (bufferAuth is the pool PDA)" (ixVaultXfer 25 BTC D (tokOf D)) [D] (expectErr := true)
  discard <| send "D (deployer) WithdrawCollateral from bob's portfolio" (ixWithdraw PFL_B D (tokOf D) 1_000_000) [D] (expectErr := true)
  discard <| send "D (deployer) InitVault again on the live vault (re-init)" (ixInitVault VAULT D PV_PFL PV.1 PV_FEE PV.2 15 (u E6) (u E6) VLT_DELAY [1]) [D, VAULT] (expectErr := true)
  discard <| send "D + vault keypair SetVaultMatcher again (re-bind)" (ixSetVaultMatcher VAULT D PV_PFL PV.1 CTX) [D, VAULT] (expectErr := true)
  discard <| send "frank WithdrawVault on erin's receipt" (ixVaultWithdraw VAULT RCPT_E FRANK (tokOf D) PV_PFL PV.1 1) [FRANK] (expectErr := true)

  say "== the feed dies: no crank for 60 slots (> maxStaleness 50) =="
  advance 60
  for m in MKTS do
    discard <| send s!"frank: StartWindDown {m.sym} (op 14, stale oracle)" (ixStartWindDown m.mkt FRANK) [FRANK]
    say s!"  {m.sym} status {(← acct m.mkt).data.get! 4} (1 = WINDDOWN)"
  say "== bankrupt legs: probe (RefreshLeg optFlag 2) + ClearDeadLeg, permissionless (no signer) =="
  discard <| send "ClearDeadLeg alice BTC WITHOUT probing the sibling (must fail 122)" (ixClearDeadLeg BTC.mkt PFL_A [ETH.mkt]) [] (expectErr := true)
  discard <| send "RefreshLeg alice ETH optFlag=0 (must fail 107: bankrupt)" (ixRefresh ETH.mkt PFL_A 0) [] (expectErr := true)
  discard <| send "probe alice ETH (RefreshLeg optFlag=2 = probeBankrupt)" (ixRefresh ETH.mkt PFL_A 2) []
  discard <| send "ClearDeadLeg alice BTC (+ trailing ETH, same slot)" (ixClearDeadLeg BTC.mkt PFL_A [ETH.mkt]) []
  discard <| send "ClearDeadLeg alice ETH" (ixClearDeadLeg ETH.mkt PFL_A) []
  discard <| send "ClearDeadLeg bob BTC" (ixClearDeadLeg BTC.mkt PFL_B) []
  discard <| send "ClearDeadLeg vault LP BTC" (ixClearDeadLeg BTC.mkt PV_PFL) []
  discard <| send "ClearDeadLeg vault LP ETH" (ixClearDeadLeg ETH.mkt PV_PFL) []
  for m in MKTS do
    say s!"  {m.sym}: oiLong {← u64At m.mkt 208} oiShort {← u64At m.mkt 216} activeLegs {← u64At m.mkt 288} realizedPool {← u64At m.mkt 176} totalPosPnl {← u64At m.mkt 192} insurance {← u64At m.mkt 184} buffer {← u64At m.mkt 400} cumBadDebtPaid {← u64At m.mkt 456}"
  for m in MKTS do
    discard <| send s!"ResolveMarket {m.sym} (permissionless)" (ixResolve m.mkt) []
    say s!"  {m.sym} status {(← acct m.mkt).data.get! 4} (2 = RESOLVED) resolvedNum {← u64At m.mkt 272} resolvedDen {← u64At m.mkt 280}"
  for (nm, pfl, m) in [("bob", PFL_B, BTC), ("vault LP", PV_PFL, BTC), ("vault LP", PV_PFL, ETH)] do
    discard <| send s!"ClaimResolved {nm} {m.sym} (permissionless)" (ixClaim m.mkt pfl) []
  conservation "after resolve + claims" SUPPLY holders

  say "== exits (each signed only by the owner) =="
  for (nm, kp, pfl) in [("alice", ALICE, PFL_A), ("bob", BOB, PFL_B)] do
    let cap ← u64At pfl 88
    say s!"  {nm}: capital {cap} lockedMm {← u64At pfl 16}"
    if cap > 0 then
      let before ← splAmt (tokOf kp)
      discard <| send s!"{nm}: WithdrawCollateral {cap}" (ixWithdraw pfl kp (tokOf kp) cap.toUInt64) [kp]
      check s!"{nm} withdrawal == portfolio capital" ((← splAmt (tokOf kp)) - before == cap) s!"paid {(← splAmt (tokOf kp)) - before}"
    let lam0 := (← acct kp).lamports
    let plam := (← acct pfl).lamports
    discard <| send s!"{nm}: close portfolio (rent back)" (ixClose PCORE pfl kp kp) [kp]
    check s!"{nm} portfolio rent returned" ((← acct kp).lamports == lam0 + plam && (← acct pfl).lamports == 0) s!"+{plam} lamports"
  -- erin: vault queue (entitlement = floor(shares * vault equity / totalShares), equity = LP portfolio capital, flat)
  let sh ← u64At RCPT_E 72
  let tot ← u64At VAULT 152
  let eq ← u64At PV_PFL 88
  say s!"  erin vault shares {sh} / total {tot}; vault LP portfolio capital {eq} lockedMm {← u64At PV_PFL 16}"
  discard <| send s!"erin: RequestWithdrawVault {sh}" (ixVaultRequest VAULT RCPT_E ERIN PV_PFL sh.toUInt64) [ERIN]
  advance (VLT_DELAY + 1)
  let eBefore ← splAmt (tokOf ERIN)
  discard <| send s!"erin: WithdrawVault {sh}" (ixVaultWithdraw VAULT RCPT_E ERIN (tokOf ERIN) PV_PFL PV.1 sh.toUInt64) [ERIN]
  let ePaid := (← splAmt (tokOf ERIN)) - eBefore
  check "erin vault payout == floor(shares * equity / totalShares)" (ePaid == sh * eq / tot) s!"paid {ePaid}, expected {sh * eq / tot}"
  say s!"  erin receipt after full withdraw: shares {← u64At RCPT_E 72}, lamports {(← acct RCPT_E).lamports} (the vault has NO close-receipt instruction)"
  -- pools (entitlement = floor(shares * cash / totalShares), cash = Market.insurance (kind 0) or Market.buffer (kind 1))
  for m in MKTS do
    for (who, kp, kind, pool) in [("carol", CAROL, "ins", m.ins.1), ("dave", DAVE, "buf", m.buf.1)] do
      let rc := rcptIns who m kind
      let s ← u64At rc 8
      discard <| send s!"{who}: {kind} {m.sym} RequestWithdraw {s}" (ixInsRequest pool rc kp m.mkt s.toUInt64) [kp]
  advance (INS_DELAY + 1)
  for m in MKTS do
    for (who, kp, kind, pool) in [("carol", CAROL, "ins", m.ins.1), ("dave", DAVE, "buf", m.buf.1)] do
      let rc := rcptIns who m kind
      let s ← u64At rc 8
      let tot ← u64At pool 16
      let cash ← u64At m.mkt (if kind == "ins" then 184 else 400)
      let before ← splAmt (tokOf kp)
      discard <| send s!"{who}: {kind} {m.sym} Withdraw {s}" (ixInsWithdraw pool rc kp m.mkt (tokOf kp) s.toUInt64) [kp]
      let paid := (← splAmt (tokOf kp)) - before
      check s!"{who} {kind} {m.sym} payout == floor(shares * cash / totalShares)" (paid == s * cash / tot) s!"paid {paid}, expected {s * cash / tot} (shares {s}/{tot}, cash {cash})"
      let lam0 := (← acct kp).lamports
      let rlam := (← acct rc).lamports
      discard <| send s!"{who}: close {kind} {m.sym} receipt" (ixInsClose rc kp) [kp]
      check s!"{who} {kind} {m.sym} receipt rent returned" ((← acct kp).lamports == lam0 + rlam && (← acct rc).lamports == 0) s!"+{rlam} lamports"
  conservation "after every exit" SUPPLY holders

  say "\n== final balances (USDC, 6 decimals) =="
  let mut sumDelta : Int := 0
  for (k, amt) in alloc do
    let fin ← splAmt (tokOf k)
    sumDelta := sumDelta + (Int.ofNat fin - Int.ofNat amt)
    say s!"  {← nameOf k}: start {amt} end {fin} delta {(Int.ofNat fin) - (Int.ofNat amt)}"
  let left ← splAmt VAULT_SPL.1
  let fTot ← u64At DEX 120
  let deadIns := (← MKTS.mapM fun m => u64At m.mkt 184).foldl (· + ·) 0
  let deadBuf := (← MKTS.mapM fun m => u64At m.mkt 400).foldl (· + ·) 0
  let deadVault ← u64At PV_PFL 88
  say s!"  sum of user deltas {sumDelta}; dex vault SPL left {left} = F (reward pots) {fTot} + insurance of dead pool shares {deadIns} + buffer of dead pool shares {deadBuf} + vault LP equity of dead vault shares {deadVault} + R {← u64At DEX 112}"
  check "total out == total in - residual (no user money left except the expected residuals)" (sumDelta == -(Int.ofNat left) && left == fTot + deadIns + deadBuf + deadVault)
  for m in MKTS do
    say s!"  {m.sym}: insurance {← u64At m.mkt 184} buffer {← u64At m.mkt 400} realizedPool {← u64At m.mkt 176} rewardAccrued {← u64At m.mkt 304} insFronted {← u64At m.mkt 360}; ins pool shares left {← u64At m.ins.1 16} (dead), buf pool shares left {← u64At m.buf.1 16} (dead)"
  say s!"  vault totalShares {← u64At VAULT 152} (dead); vault LP portfolio capital {← u64At PV_PFL 88}"
  for m in MKTS do
    discard <| send s!"close market {m.sym} (needs I = B = F = 0: refused while dead-share dust and the reward pot remain)" (ixClose PCORE m.mkt FRANK FRANK) [FRANK] (expectErr := true)

  say "\n== account inventory at the end (every account the sim created) =="
  let st ← get
  for k in st.keys do
    let a := st.c.acctOrEmpty k
    if a.executable then continue
    let nm ← nameOf k
    let own := if a.owner == SYS then "system" else if a.owner == TOK then "spl-token" else progName a.owner
    let allZero := a.data.data.all (· == 0)
    let spl := if a.owner == TOK && a.data.size == 165 then s!" usdc {a.splAmount}" else ""
    say s!"  {nm} owner={own} lamports={a.lamports} data={a.data.size}B{if allZero then " (all zero)" else ""}{spl}"
  say s!"\n{st.txs} transactions executed; post-burn signer log:"
  for e in st.sigLog do if e.startsWith "post-burn" then say s!"  {e}"
  say s!"FAILURES ({st.failures.size}): {st.failures}"
end BV

#eval show IO Unit from do
  let c0 : Chain := { accts := fun _ => none, slot := 1000, unixTimestamp := 1_760_000_000 }
  let t0 ← IO.monoMsNow
  let (_, _) ← (BV.main.run { c := c0 })
  IO.println s!"wall {(← IO.monoMsNow) - t0} ms"
