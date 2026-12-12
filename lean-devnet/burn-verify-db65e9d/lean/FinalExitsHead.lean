/- HEAD-tree variant of FinalExits.lean (OUR glue): identical except lines 109-110, which switch on lean-svm 413d10e committed CPI writeback (linkedCalleeProgs = our 6 programs, #59) and turn the nested side table off. Produced FinalExits-head-output.txt on /home/ubuntu/build-tree/4750c04. Does not compile on lean-svm 0a4ed4d (no linkedCalleeProgs field). -/
/- FinalExits.lean -- OUR exit sim for the final audit (percolator-lean 4750c04 vs the deployed mainnet code; not upstream).
   Exercises on the REAL handlers (core, oracle_adapter, insurance_module, oracle_amm_matcher, percolator_vault and, new
   here, reward_module), through lean-svm's serializeTxWithCpi -> dispatch -> commitTx, the exit path of every fund type
   we hold on mainnet, with round-11 (lean-mainnet-v8.json) delays:
     vault lockupSlots 2800 AND withdrawDelaySlots 2800 (the queued path; upstream's vault existence theorem covers only
     delay = 0), pools cooldown 0 / withdrawDelaySlots 2800, AMM cooldownSlots 2800, maxFront 5000, maxStaleness 9000,
     minMm 1 USDC, IM 500 / MM 250 / liqFee 50 / tradeFee 2. Shortened for runtime: maxMove 30 bps (r11: 5).
   Fund types ("ours" = key OURS): a ~19x cross long BTC / short ETH vs the vault AMM, a $10 canary cross, the vault LP
   shares (we are the only LP besides the 1000 dead shares), receipts in the insurance AND buffer pool of BOTH markets,
   and a reward-module bid (StartEpoch / SubmitBid / SettleEpoch / ClaimQuote on a market fee pot F).
   Phase L (live oracle): close the cross against the AMM, flat withdraw, vault queued exit through the 5 x IM gate
   (RequestVaultAmmExit when it binds), pool queued exits, reward claim.
   Phase W (wind-down): multi-bankrupt (one portfolio bankrupt on BOTH markets, two more on one each), feed death,
   StartWindDown x2, permissionless probeBankrupt + ClearDeadLeg (signers = []), Resolve x2, ClaimResolved in an
   arbitrary order, then all our exits.
   Every payout is CHECKed against an entitlement computed independently from the pre-state; conservation and the
   bucket sums are CHECKed per phase.
   The library/glue part (keys, cpiExec + nested side table, St/send/probe, builders) is copied from FlatExitNI.lean
   (OUR glue, labelled there); additions: RewardModule in dispatchOf, the optional AMM cooldown field, reward builders. -/
import Percolator.Core.Dispatch
import Percolator.OracleAdapter
import Percolator.InsuranceModule
import Percolator.OracleAmmMatcher
import Percolator.PercolatorVault
import Percolator.RewardModule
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
def PREW  := key "prog:reward_module"
def PYTH  := key "prog:pyth-receiver (feed owner pinned at InitAdapter / InitOracleAmm)"
def LOADER : Pubkey := bpfUpgradeableLoaderProgId

def dispatchOf (p : Pubkey) : Option (Ptr → SolanaM Unit) :=
  if p == PCORE then some Percolator.Core.dispatch
  else if p == PADP then some Percolator.OracleAdapter.dispatch
  else if p == PINS then some Percolator.InsuranceModule.dispatch
  else if p == PAMM then some Percolator.OracleAmmMatcher.dispatch
  else if p == PVLT then some Percolator.PercolatorVault.dispatch
  else if p == PREW then some Percolator.RewardModule.dispatch
  else none

def progName (p : Pubkey) : String :=
  if p == PCORE then "core" else if p == PADP then "adapter" else if p == PINS then "insurance"
  else if p == PAMM then "amm" else if p == PVLT then "vault" else if p == PREW then "reward" else "?"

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
/-! ### tree-specific CPI-model switches (OUR glue)
  `linkCallees`: identity on lean-svm 0a4ed4d (deployed-era model, which has no such field). For the HEAD run
  (lean-svm 413d10e) the runner swaps in `{ s with linkedCalleeProgs := <our 6 program ids> }`, i.e. 413d10e's
  `.committed` writeback mode (#59: Agave baseline-diff, a callee's nested owner-authorized writes reach the caller).
  `USE_SIDE`: the nested-frame side table below (needed on 0a4ed4d); the HEAD runner also tests it switched off. -/
def linkCallees (s : SvmState) : SvmState := { s with linkedCalleeProgs := [PCORE, PADP, PINS, PAMM, PVLT, PREW].map pubkeyToBytes }
def USE_SIDE : Bool := false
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
      let s := linkCallees (serializeTxWithCpi cc tmetas signers ix pid (cpiExec side c fuel))
      match disp ACC_MEM_LO s with
      | .err e _ => (if e == 0 then 1 else e, mem)
      | .ok () sp =>
        let cc' := commitTx cc tmetas signers sp
        let regions : List (CpiAccountInfo × ChainAcct) :=
          (infos.filter (·.isWritable)).map fun i => (i, cc'.acctOrEmpty (infoKey i))
        let foreignChanged := regions.filterMap fun (_, post) =>
          let pre := cc.acctOrEmpty post.key
          if pre.owner != pid && (pre.data.data != post.data.data || pre.lamports != post.lamports) then some post else none
        let n := if USE_SIDE then sidePush side foreignChanged else 1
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
  forbidden : List Pubkey := []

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
def send (label : String) (ix : Ix) (signers : List Pubkey) (expectErr : Bool := false) (quiet : Bool := false) : SimM Bool := do
  for m in ix.metas do addKey m.key
  let st ← get
  for s in signers do
    if st.forbidden.contains s then
      throw <| IO.userError s!"FORBIDDEN SIGNER at '{label}': {← nameOf s} is the protected owner"
  if st.afterBurn && !expectErr then
    for s in signers do
      unless st.users.contains s do
        throw <| IO.userError s!"SIGNER POLICY VIOLATION at '{label}': {← nameOf s} is not a user key"
  let disp := (dispatchOf ix.prog).get!
  let side ← IO.mkRef (#[] : Array ChainAcct)
  let s := linkCallees (serializeTxWithCpi st.c ix.metas signers ix.data ix.prog (cpiExec side st.c 4))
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
    else if !quiet then say s!"  ok  {label}  [signers: {signerNames}]"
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
  let s := linkCallees (serializeTxWithCpi st.c ix.metas signers ix.data ix.prog (cpiExec side st.c 4))
  match (dispatchOf ix.prog).get! ACC_MEM_LO s with
  | .ok () _ => return true
  | .err _ _ => return false

/-- Dry-run: the error code (0 = success). -/
def probeCode (ix : Ix) (signers : List Pubkey) : SimM UInt64 := do
  let st ← get
  let side ← IO.mkRef (#[] : Array ChainAcct)
  let s := linkCallees (serializeTxWithCpi st.c ix.metas signers ix.data ix.prog (cpiExec side st.c 4))
  match (dispatchOf ix.prog).get! ACC_MEM_LO s with
  | .ok () _ => return 0
  | .err e _ => return e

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
def ixInitAmm (ctx lpPfl : Pubkey) (mk : List (Pubkey × Pubkey × Pubkey × UInt64 × List UInt8)) (cooldown : UInt64 := 0) : Ix :=
  let hdr := [(0, [0, 0, mk.length.toUInt8]), (4, le64 5), (12, le64 2), (20, le64 7), (28, le64 5), (36, le64 10_000), (44, le64 20_000)]
  let per := (mk.zip (List.range mk.length)).foldl (fun acc ((_, _, _, mid, fid), i) =>
    let o := 64 + i * 80
    acc ++ [(o, [1, 1, 1]), (o + 8, le64 mid), (o + 16, le64 (u (100 * E6))), (o + 24, le64 (u (50 * E6))),
            (o + 32, le64 60), (o + 40, le64 500), (o + 48, fid)]) []
  ⟨PAMM, [w ctx, r lpPfl, r PCORE] ++ (mk.map fun (feed, m, adp, _, _) => [r feed, r m, r adp]).flatten,
   mkData (64 + mk.length * 80 + 8) (hdr ++ per ++ [(64 + mk.length * 80, le64 cooldown)])⟩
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

/-! ## scenario (OURS) -/
namespace BV
def D := key "deployer (setup payer; NOT allowed to sign after the burn point)"
def OURS := key "ours (funder; owns our prize accounts)"
def ALICE := key "alice"
def BOB := key "bob"
def CAROL := key "carol"
def DAVE := key "dave"
def BIDDER2 := key "bidder2"
def FRANK := key "frank (fresh keeper key, no stored role)"
def tokOf (k : Pubkey) : Pubkey := key ("tok:" ++ toString k.w0)
def tgtOf (k : Pubkey) : Pubkey := key ("tgt:" ++ toString k.w0)
def TGT := key "target-mint (reward buy-and-burn token)"
def PFL_X := key "pfl:ours-cross"
def PFL_K := key "pfl:ours-canary"
def PFL_A := key "pfl:alice"
def PFL_B := key "pfl:bob"
def PFL_D := key "pfl:dave"
def VAULT := key "pv-vault"
def PV := findPda [tagBytes "pvlt", pubkeyToBytes VAULT] PVLT
def PV_PFL := key "pv-pfl"
def PV_FEE := key "pv-fee-tok"
def CTX := key "amm-ctx"
def RCPT_V := key "rcpt:ours-vault"
def INS_DELAY : UInt64 := 2800
def VLT_DELAY : UInt64 := 2800
def VLT_LOCKUP : UInt64 := 2800
def AMM_COOLDOWN : UInt64 := 2800
def MAX_STALE : UInt64 := 9000
def EPOCH_SLOTS : UInt64 := 32

structure Mkt where
  sym : String
  mkt : Pubkey
  adp : Pubkey
  feed : Pubkey
  fid : List UInt8
  orac : Pubkey × UInt8
  ins : Pubkey × UInt8
  buf : Pubkey × UInt8
  rcfg : Pubkey
  rpda : Pubkey × UInt8
  qv : Pubkey
  esc : Pubkey

def mkMkt (sym : String) (fidByte : UInt8) : Mkt :=
  let mkt := key ("mkt:" ++ sym); let adp := key ("adp:" ++ sym); let rcfg := key ("rewcfg:" ++ sym)
  { sym, mkt, adp, feed := key ("feed:" ++ sym), fid := List.replicate 32 fidByte,
    orac := findPda [tagBytes "orac", pubkeyToBytes adp] PADP,
    ins := findPda [tagBytes "ins_pool", pubkeyToBytes mkt, le64 0, le64 INS_DELAY] PINS,
    buf := findPda [tagBytes "buf_pool", pubkeyToBytes mkt, le64 0, le64 INS_DELAY] PINS,
    rcfg, rpda := findPda [tagBytes "rewm", pubkeyToBytes rcfg] PREW,
    qv := key ("rew-quote-vault:" ++ sym), esc := key ("rew-target-escrow:" ++ sym) }
def BTC := mkMkt "BTC" 0x11
def ETH := mkMkt "ETH" 0x22
def MKTS := [BTC, ETH]
def rcptIns (who : String) (m : Mkt) (kind : String) : Pubkey := key s!"rcpt:{who}:{kind}:{m.sym}"
def epochOf (m : Mkt) (n : Nat) : Pubkey := key s!"epoch:{m.sym}:{n}"
def bidOf (who : String) (m : Mkt) (n : Nat) : Pubkey := key s!"bid:{who}:{m.sym}:{n}"

/-! ### reward-module builders (layouts from RewardModule.lean docstrings) -/
def ixInitReward (m : Mkt) (admin : Pubkey) (epochSlots minBatch rate : UInt64) : Ix :=
  ⟨PREW, [w m.rcfg, r admin, r PCORE, r DEX, r m.mkt, r m.rpda.1, r MINT, r m.qv, r TOK, r TGT, r m.esc, r TOK],
   mkData 28 [(0, [0, m.rpda.2, 0, 0]), (4, le64 epochSlots), (12, le64 minBatch), (20, le64 rate)]⟩
def ixStartEpoch (m : Mkt) (ep : Pubkey) : Ix :=
  ⟨PREW, [w m.rcfg, w ep, w DEX, w m.mkt, r m.rpda.1, r MINT, w VAULT_SPL.1, w m.qv, r TOK, r PCORE], ⟨#[1]⟩⟩
def ixSubmitBid (m : Mkt) (ep rc bidder : Pubkey) (amt : UInt64) : Ix :=
  ⟨PREW, [r m.rcfg, w ep, w rc, r bidder, w (tgtOf bidder), w m.esc, r TGT, r TOK], mkData 9 [(0, [2]), (1, le64 amt)]⟩
def ixSettle (m : Mkt) (ep : Pubkey) : Ix :=
  ⟨PREW, [w m.rcfg, w ep, r m.rpda.1, w m.esc, w TGT, r TOK], ⟨#[3]⟩⟩
def ixClaimQuote (m : Mkt) (ep rc bidder : Pubkey) : Ix :=
  ⟨PREW, [w m.rcfg, w ep, w rc, w bidder, r m.rpda.1, w m.qv, w (tokOf bidder), r MINT, r TOK], ⟨#[4]⟩⟩

def splAmt (k : Pubkey) : SimM Nat := return (← acct k).splAmount.toNat
def u64At (k : Pubkey) (off : Nat) : SimM Nat := return (rdU64 (← acct k).data off).toNat
def markOf (m : Mkt) : SimM Nat := u64At m.mkt 80

def pflKeys : List Pubkey := [PFL_X, PFL_K, PFL_A, PFL_B, PFL_D, PV_PFL]

structure World where
  supply : Nat
  holders : List Pubkey     -- user USDC token accounts
  custody : List Pubkey     -- module custody outside the DEX vault (reward quote vaults, vault fee account)

/-- DEX conservation: SPL vault == Dex.vaultBalance == C + I + R + F + B; users + module custody + DEX vault == minted. -/
def conservation (label : String) (wd : World) : SimM Unit := do
  let spl ← splAmt VAULT_SPL.1
  let vb ← u64At DEX 88
  let sumB ← [96, 104, 112, 120, 128].foldlM (fun s o => return s + (← u64At DEX o)) 0
  let held ← wd.holders.foldlM (fun s h => return s + (← splAmt h)) 0
  let cust ← wd.custody.foldlM (fun s h => return s + (← splAmt h)) 0
  check s!"conservation [{label}]" (spl == vb && vb == sumB && held + cust + spl == wd.supply)
    s!"vaultSPL {spl} vaultBalance {vb} C+I+R+F+B {sumB} | users {held} + module custody {cust} + vault {spl} (minted {wd.supply}); C {← u64At DEX 96} I {← u64At DEX 104} R {← u64At DEX 112} F {← u64At DEX 120} B {← u64At DEX 128}"

/-- TypedChainBucketSumsConserved, evaluated concretely. -/
def bucketSums (label : String) : SimM Unit := do
  let mut sC := 0
  for p in pflKeys do
    let a ← acct p
    if a.owner == PCORE && a.data.size == 976 && byteArrayReadU32 a.data 0 == Percolator.MAGIC_PORTFOLIO
        && byteArrayReadPubkey a.data 24 == DEX then
      sC := sC + (rdU64 a.data 88).toNat + (rdU64 a.data 16).toNat
  let mut sM := 0
  for m in MKTS do
    sM := sM + (← u64At m.mkt 184) + (← u64At m.mkt 400) + (← u64At m.mkt 304)
  let dC ← u64At DEX 96
  let dM := (← u64At DEX 104) + (← u64At DEX 128) + (← u64At DEX 120)
  check s!"bucket sums [{label}]" (sC == dC && sM == dM)
    s!"sum(pfl capital+lockedMm) {sC} vs Dex.totalCapital {dC}; sum(mkt I+B+F) {sM} vs Dex I+B+F {dM}"

def crankTo (m : Mkt) (price : UInt64) (quiet : Bool := false) : SimM Bool := do
  let st ← get
  setAcct { key := m.feed, owner := PYTH, lamports := 10_000_000, data := feedData m.fid price st.c.unixTimestamp st.c.slot }
  send s!"crank {m.sym} -> feed {price}" (ixCrank m.adp m.mkt m.feed m.orac.1) [] (quiet := quiet)

/-- Price path: cranks only (one tx per market per slot), summarised at the end. -/
def stepPrices (targets : List (Mkt × Nat)) (maxSteps : Nat := 400) : SimM Unit := do
  let mut n := 0
  for _ in [0:maxSteps] do
    let mut done := true
    advance 1
    for (m, t) in targets do
      let cur ← markOf m
      if cur != t then
        done := false
        n := n + 1
        discard <| crankTo m t.toUInt64 (quiet := true)
    if done then break
  for (m, t) in targets do
    say s!"  {n} cranks: mark {m.sym} = {(← markOf m)} (target {t})"

def legsOf (pfl : Pubkey) : SimM String := do
  let a ← acct pfl
  let legs := (List.range 8).filterMap fun j =>
    let b := 144 + j * 104
    if a.data.get! b == 0 then none
    else some s!"leg{j}(mid {rdU64 a.data (b+8)} side {a.data.get! (b+1)} rawBasis {rdU64 a.data (b+48)} posPnl {rdU64 a.data (b+64)} lockedMm {rdU64 a.data (b+96)})"
  return s!"capital {rdU64 a.data 88} lockedMm {rdU64 a.data 16} totalIm {rdU64 a.data 104} legs {legs}"

def legPosPnl (pfl : Pubkey) (mid : Nat) : SimM Nat := do
  let a ← acct pfl
  let mut v := 0
  for j in List.range 8 do
    let b := 144 + j * 104
    if a.data.get! b != 0 && (rdU64 a.data (b + 8)).toNat == mid then v := (rdU64 a.data (b + 64)).toNat
  return v

def legOpen (pfl : Pubkey) (mid : Nat) : SimM Bool := do
  let a ← acct pfl
  return (List.range 8).any fun j =>
    let b := 144 + j * 104
    a.data.get! b != 0 && (rdU64 a.data (b + 8)).toNat == mid && a.data.get! (b + 1) != Percolator.SIDE_FLAT

def sendFirst (label : String) (alts : List Ix) (signers : List Pubkey) : SimM Bool := do
  for ix in alts do
    if ← probe ix signers then return (← send label ix signers)
  for ix in alts do
    say s!"  .. {label}: alternative refused with {← probeCode ix signers}"
  discard <| send label (alts.headD ⟨PCORE, [], ByteArray.empty⟩) signers
  return false

def crankAll : SimM Unit := do
  advance 1
  for m in MKTS do discard <| crankTo m (← markOf m).toUInt64 (quiet := true)
  for (nm, pfl) in [("vault LP", PV_PFL), ("ours cross", PFL_X), ("ours canary", PFL_K), ("alice", PFL_A), ("bob", PFL_B), ("dave", PFL_D)] do
    for m in MKTS do
      if ← probe (ixRefresh m.mkt pfl 0) [] then
        discard <| send s!"keeper: RefreshLeg {nm} {m.sym}" (ixRefresh m.mkt pfl 0) [] (quiet := true)

/-- Close every open leg of `pfl` against the AMM with mode 1 (reduce), both orders, with/without trailing sibling. -/
def closeAgainstAmm (nm : String) (pfl owner : Pubkey) (legs : List (Mkt × Bool × Nat)) : SimM Unit := do
  for _ in [0:3] do
    for (m, long, q) in legs do
      let other := (MKTS.filter (·.sym != m.sym)).map (·.mkt)
      let mid ← u64At m.mkt 8
      if ← legOpen pfl mid then
        crankAll
        let alts := [ixTradeAmm m.mkt pfl owner PV_PFL CTX m.feed long (u q) 0 1 other, ixTradeAmm m.mkt pfl owner PV_PFL CTX m.feed long (u q) 0 1]
        let codes ← alts.mapM fun ix => probeCode ix [owner]
        if codes.any (· == 0) then
          discard <| sendFirst s!"{nm}: close {m.sym} vs AMM (mode 1, reduce-only)" alts [owner]
        else say s!"  .. {nm}: close {m.sym} not admissible yet, codes {codes}"

/-- Pool exit with the entitlement CHECK: payout == min(floor(burn * cash / totalShares), floor(burn * exitCap / pending)). -/
def poolWithdraw (who : String) (kp : Pubkey) (m : Mkt) (kind : String) : SimM Unit := do
  let pool := if kind == "ins" then m.ins.1 else m.buf.1
  let rc := rcptIns who m kind
  let s ← u64At rc 8
  let pend ← u64At rc 88
  let ecap ← u64At rc 120
  let tot ← u64At pool 16
  let cash ← u64At m.mkt (if kind == "ins" then 184 else 400)
  let live := s * cash / tot
  let capL := if pend == 0 then live else s * ecap / pend
  let expect := min live capL
  let before ← splAmt (tokOf kp)
  let ok ← send s!"{who}: {kind} pool {m.sym} Withdraw {s} (queued, matured)" (ixInsWithdraw pool rc kp m.mkt (tokOf kp) s.toUInt64) [kp]
  let paid := (← splAmt (tokOf kp)) - before
  check s!"{who} {kind} {m.sym} payout == min(floor(burn*cash/tot), floor(burn*exitCap/pending))" (ok && paid == expect)
    s!"paid {paid} expected {expect} (live {live}, cap {capL}; burn {s} cash {cash} totalShares {tot} pending {pend} exitCap {ecap})"
  if ok then discard <| send s!"{who}: close {kind} {m.sym} receipt (rent back)" (ixInsClose rc kp) [kp]

def poolRequest (who : String) (kp : Pubkey) (m : Mkt) (kind : String) : SimM Unit := do
  let pool := if kind == "ins" then m.ins.1 else m.buf.1
  let rc := rcptIns who m kind
  let s ← u64At rc 8
  let tot ← u64At pool 16
  let cash ← u64At m.mkt (if kind == "ins" then 184 else 400)
  discard <| send s!"{who}: {kind} pool {m.sym} RequestWithdraw {s}" (ixInsRequest pool rc kp m.mkt s.toUInt64) [kp]
  check s!"{who} {kind} {m.sym} request snapshot exitCap == floor(req*cash/tot)" ((← u64At rc 120) == s * cash / tot)
    s!"exitCap {← u64At rc 120} expected {s * cash / tot}"

/-- Vault queued exit with the entitlement CHECK. -/
def vaultWithdraw (label : String) (burn : Nat) (mkts : List Pubkey) : SimM Bool := do
  let cap := (← u64At PV_PFL 88) + (← u64At PV_PFL 16)
  let tot ← u64At VAULT 152
  let pend ← u64At RCPT_V 88
  let ecap ← u64At RCPT_V 120
  let live := if cap == 0 then 0 else burn * cap / tot
  let capL := if pend == 0 then live else burn * ecap / pend
  let expect := min live capL
  let before ← splAmt (tokOf OURS)
  let ok ← send label (ixVaultWithdraw VAULT RCPT_V OURS (tokOf OURS) PV_PFL PV.1 burn.toUInt64 mkts) [OURS]
  let paid := (← splAmt (tokOf OURS)) - before
  check s!"vault payout == min(floor(burn*(capital+lockedMm)/totalShares), floor(burn*exitCap/pending))" (ok && paid == expect)
    s!"paid {paid} expected {expect} (live {live}, cap {capL}; burn {burn} LP capital+lockedMm {cap} totalShares {tot} pending {pend} exitCap {ecap})"
  return ok

def vaultRequest (sh : Nat) (mkts : List Pubkey) : SimM Unit := do
  let cap := (← u64At PV_PFL 88) + (← u64At PV_PFL 16)
  let tot ← u64At VAULT 152
  discard <| send s!"ours: RequestWithdrawVault {sh} (all our shares)" (ixVaultRequest VAULT RCPT_V OURS PV_PFL sh.toUInt64 mkts) [OURS]
  check "vault request snapshot exitCap == floor(req*(capital+lockedMm)/totalShares)" ((← u64At RCPT_V 120) == sh * cap / tot)
    s!"exitCap {← u64At RCPT_V 120} expected {sh * cap / tot}; unlock {← u64At RCPT_V 96}; vault totalPendingShares {← u64At VAULT 296}"

def flatWithdraw (nm : String) (pfl owner : Pubkey) : SimM Unit := do
  say s!"  {nm} before withdraw: {← legsOf pfl}"
  let cap ← u64At pfl 88
  let before ← splAmt (tokOf owner)
  let ok ← if cap > 0 then send s!"{nm}: WithdrawCollateral {cap} (all capital, op 7)" (ixWithdraw pfl owner (tokOf owner) cap.toUInt64) [owner] else pure true
  let paid := (← splAmt (tokOf owner)) - before
  check s!"{nm} flat withdraw pays exactly its capital" (ok && paid == cap && (← u64At pfl 88) == 0) s!"paid {paid} capital {cap}"
  let closed ← send s!"{nm}: CloseAccount portfolio (rent back)" (ixClose PCORE pfl owner owner) [owner]
  check s!"{nm} portfolio closed" closed

/-! ## common setup: DEX, 2 markets, adapters, 4 pools, reward cfgs, vault + AMM; then the burn point -/
def setupWorld : SimM World := do
  let alloc := [(OURS, 10_000 * E6), (ALICE, 2_000 * E6), (BOB, 1_000 * E6), (CAROL, 1_000 * E6), (DAVE, 1_000 * E6),
    (BIDDER2, 0), (FRANK, 10 * E6)]
  let SUPPLY := alloc.foldl (fun s (_, a) => s + a) 0
  let names := [(D, "D(deployer)"), (OURS, "ours"), (ALICE, "alice"), (BOB, "bob"), (CAROL, "carol"), (DAVE, "dave"),
    (BIDDER2, "bidder2"), (FRANK, "frank(keeper)"), (VAULT, "vault-acct-keypair"), (CTX, "amm-ctx-keypair"),
    (BTC.adp, "adp-BTC-keypair"), (ETH.adp, "adp-ETH-keypair"), (RCPT_V, "ours-vault-receipt-keypair"),
    (BTC.rcfg, "rewcfg-BTC-keypair"), (ETH.rcfg, "rewcfg-ETH-keypair"),
    (PFL_X, "ours-cross-pfl-keypair"), (PFL_K, "ours-canary-pfl-keypair"), (PFL_A, "alice-pfl-keypair"),
    (PFL_B, "bob-pfl-keypair"), (PFL_D, "dave-pfl-keypair")] ++
    (MKTS.map fun m => [(rcptIns "ours" m "ins", s!"ours-ins-{m.sym}-receipt-keypair"), (rcptIns "ours" m "buf", s!"ours-buf-{m.sym}-receipt-keypair"),
      (rcptIns "carol" m "ins", s!"carol-ins-{m.sym}-receipt-keypair"), (bidOf "ours" m 1, s!"ours-bid-{m.sym}-keypair"), (bidOf "bidder2" m 1, s!"bidder2-bid-{m.sym}-keypair")]).flatten
  modify fun st => { st with names := names }
  say "== setup (deployer D) =="
  setAcct { key := MINT, owner := TOK, lamports := 1_461_600, data := mintData 6 D SUPPLY.toUInt64 }
  setAcct { key := TGT, owner := TOK, lamports := 1_461_600, data := mintData 6 D (u (1_000 * E6)) }
  for p in [PCORE, PADP, PINS, PAMM, PVLT, PREW] do
    setAcct { key := p, owner := LOADER, lamports := 1, data := ByteArray.empty, executable := true }
  for p in [TOK, SYS] do setAcct { key := p, owner := LOADER, lamports := 1, data := ByteArray.empty, executable := true }
  setAcct { key := D, owner := SYS, lamports := 100_000_000_000, data := ByteArray.empty }
  for (k, amt) in alloc do
    setAcct { key := k, owner := SYS, lamports := 10_000_000_000, data := ByteArray.empty }
    setAcct { key := tokOf k, owner := TOK, lamports := 2_039_280, data := tokData MINT k amt.toUInt64 }
  for (k, amt) in [(OURS, 600 * E6), (BIDDER2, 400 * E6)] do
    setAcct { key := tgtOf k, owner := TOK, lamports := 2_039_280, data := tokData TGT k amt.toUInt64 }
  setAcct { key := DEX, owner := PCORE, lamports := 2_000_000, data := bytesOf 136 }
  discard <| send "InitDex" (ixInitDex D) [D]
  for m in MKTS do
    setAcct { key := m.mkt, owner := PCORE, lamports := 5_000_000, data := bytesOf 464 }
    setAcct { key := m.adp, owner := PADP, lamports := 3_000_000, data := bytesOf 312 }
    setAcct { key := m.feed, owner := PYTH, lamports := 10_000_000, data := feedData m.fid (u (100 * E6)) (← get).c.unixTimestamp (← get).c.slot }
    discard <| send s!"CreateMarket {m.sym} (rewardRecipient = reward PDA, insuranceAuth / bufferAuth = pool PDAs)"
      (ixCreateMarket m.mkt m.orac.1 D m.rpda.1 m.ins.1 m.buf.1 (u (100 * E6)) 500 250 50 2 30 (u (1_000_000 * E6)) 0 MAX_STALE (u E6) 0 5000) [D]
    discard <| send s!"InitAdapter {m.sym}" (ixInitAdapter m.adp D m.mkt m.feed m.orac.2 m.fid) [D, m.adp]
    discard <| send s!"InitPool {m.sym} insurance (kind 0, delay {INS_DELAY})" (ixInsInitPool m.ins.1 D m.mkt m.ins.2 0 3_000_000 INS_DELAY 0) [D]
    discard <| send s!"InitPool {m.sym} buffer (kind 1, delay {INS_DELAY})" (ixInsInitPool m.buf.1 D m.mkt m.buf.2 0 3_000_000 INS_DELAY 1) [D]
    setAcct { key := m.rcfg, owner := PREW, lamports := 3_700_000, data := bytesOf 400 }
    setAcct { key := m.qv, owner := TOK, lamports := 2_039_280, data := tokData MINT m.rpda.1 0 }
    setAcct { key := m.esc, owner := TOK, lamports := 2_039_280, data := tokData TGT m.rpda.1 0 }
    discard <| send s!"InitReward {m.sym} (epochSlots {EPOCH_SLOTS}, minBatch 1, rate 1e6)" (ixInitReward m D EPOCH_SLOTS 1 1_000_000) [D, m.rcfg]
    advance 1
    discard <| crankTo m (u (100 * E6))
  let midB ← u64At BTC.mkt 8
  let midE ← u64At ETH.mkt 8
  setAcct { key := VAULT, owner := PVLT, lamports := 3_000_000, data := bytesOf 304 }
  setAcct { key := PV_PFL, owner := PCORE, lamports := 7_000_000, data := bytesOf 976 }
  setAcct { key := PV_FEE, owner := TOK, lamports := 2_039_280, data := tokData MINT PV.1 0 }
  discard <| send s!"InitVault (lockup {VLT_LOCKUP}, withdrawDelay {VLT_DELAY})" (ixInitVault VAULT D PV_PFL PV.1 PV_FEE PV.2 VLT_LOCKUP (u (1_000_000_000 * E6)) (u E6) VLT_DELAY [u midB, u midE]) [D, VAULT]
  setAcct { key := RCPT_V, owner := PVLT, lamports := 2_000_000, data := bytesOf 152 }
  discard <| send "ours: DepositVault 3,775.97 (we are the vault LP)" (ixVaultDeposit VAULT RCPT_V OURS (tokOf OURS) PV_PFL 3_775_970_000) [OURS, RCPT_V]
  setAcct { key := CTX, owner := PAMM, lamports := 14_000_000, data := bytesOf 1856 }
  discard <| send s!"InitOracleAmm (cooldownSlots {AMM_COOLDOWN})" (ixInitAmm CTX PV_PFL [(BTC.feed, BTC.mkt, BTC.adp, u midB, BTC.fid), (ETH.feed, ETH.mkt, ETH.adp, u midE, ETH.fid)] AMM_COOLDOWN) [D, CTX]
  discard <| send "SetVaultMatcher" (ixSetVaultMatcher VAULT D PV_PFL PV.1 CTX) [D, VAULT]
  say s!"  AMM cooldownSlots {← u64At CTX 304}; vault lockup {← u64At VAULT 136} withdrawDelay {← u64At VAULT 264}; pool delays {← u64At BTC.ins.1 152}/{← u64At BTC.buf.1 152}; vault shares ours {← u64At RCPT_V 72} total {← u64At VAULT 152}"
  let wd : World := { supply := SUPPLY, holders := alloc.map (tokOf ·.1), custody := [PV_FEE, BTC.qv, ETH.qv] }
  conservation "after setup" wd
  say "\n== BURN POINT: from here every signer must be a user key, a user's fresh account keypair, or a keeper key with no role =="
  let userOwned := [PFL_X, PFL_K, PFL_A, PFL_B, PFL_D] ++
    (MKTS.map fun m => [rcptIns "ours" m "ins", rcptIns "ours" m "buf", rcptIns "carol" m "ins", bidOf "ours" m 1, bidOf "bidder2" m 1]).flatten
  modify fun st => { st with afterBurn := true, users := [OURS, ALICE, BOB, CAROL, DAVE, BIDDER2, FRANK] ++ userOwned }
  say "== pool deposits: ours 686.54 into each of the 4 pools; carol 300 into each insurance pool =="
  for m in MKTS do
    for (who, kp, kind, pool, amt) in [("ours", OURS, "ins", m.ins.1, 686_540_000), ("ours", OURS, "buf", m.buf.1, 686_540_000), ("carol", CAROL, "ins", m.ins.1, 300_000_000)] do
      let rc := rcptIns who m kind
      setAcct { key := rc, owner := PINS, lamports := 1_900_000, data := bytesOf 136 }
      discard <| send s!"{who}: {kind} pool {m.sym} Deposit {amt}" (ixInsDeposit pool rc kp m.mkt (tokOf kp) (u amt) true) [kp, rc]
  return wd

/-- Open our cross (31 BTC long / 31 ETH short at 100, deposit 343.27: ~18x) and the $10 canary (0.95 / 0.95). -/
def openOurs : SimM Unit := do
  for (nm, pfl, amt) in [("ours cross", PFL_X, 343_270_000), ("ours canary", PFL_K, 10_000_000)] do
    setAcct { key := pfl, owner := PCORE, lamports := 7_700_000, data := bytesOf 976 }
    discard <| send s!"{nm}: InitPortfolio" (ixInitPortfolio pfl OURS) [OURS, pfl]
    discard <| send s!"{nm}: DepositCollateral {amt}" (ixDeposit pfl OURS (tokOf OURS) (u amt)) [OURS]
  advance 1
  for m in MKTS do discard <| crankTo m (← markOf m).toUInt64
  discard <| send "ours cross: long 31 BTC vs AMM" (ixTradeAmm BTC.mkt PFL_X OURS PV_PFL CTX BTC.feed true (u (31 * E6)) (u (102 * E6))) [OURS]
  discard <| send "ours cross: short 31 ETH vs AMM" (ixTradeAmm ETH.mkt PFL_X OURS PV_PFL CTX ETH.feed false (u (31 * E6)) (u (98 * E6)) 0 [BTC.mkt]) [OURS]
  discard <| sendFirst "ours canary: long 0.95 BTC vs AMM" [ixTradeAmm BTC.mkt PFL_K OURS PV_PFL CTX BTC.feed true 950_000 (u (102 * E6)),
    ixTradeAmm BTC.mkt PFL_K OURS PV_PFL CTX BTC.feed true 950_000 (u (102 * E6)) 0 [ETH.mkt]] [OURS]
  discard <| send "ours canary: short 0.95 ETH vs AMM" (ixTradeAmm ETH.mkt PFL_K OURS PV_PFL CTX ETH.feed false 950_000 (u (98 * E6)) 0 [BTC.mkt]) [OURS]
  say s!"  ours cross: {← legsOf PFL_X}"
  say s!"  ours canary: {← legsOf PFL_K}"

def openThird (nm : String) (kp pfl : Pubkey) (dep : Nat) (trades : List (Mkt × Bool × Nat)) : SimM Unit := do
  setAcct { key := pfl, owner := PCORE, lamports := 7_700_000, data := bytesOf 976 }
  discard <| send s!"{nm}: InitPortfolio" (ixInitPortfolio pfl kp) [kp, pfl]
  discard <| send s!"{nm}: DepositCollateral {dep}" (ixDeposit pfl kp (tokOf kp) (u dep)) [kp]
  for (m, long, q) in trades do
    let lim : UInt64 := if long then u (110 * E6) else u (90 * E6)
    let other := (MKTS.filter (·.sym != m.sym)).map (·.mkt)
    discard <| sendFirst s!"{nm}: {if long then "long" else "short"} {q} {m.sym} vs AMM"
      [ixTradeAmm m.mkt pfl kp PV_PFL CTX m.feed long (u q) lim 0, ixTradeAmm m.mkt pfl kp PV_PFL CTX m.feed long (u q) lim 0 other,
       ixTradeAmm m.mkt pfl kp PV_PFL CTX m.feed long (u q) lim 4, ixTradeAmm m.mkt pfl kp PV_PFL CTX m.feed long (u q) lim 4 other] [kp]

/-- Reward epoch on market m: StartEpoch (pulls F), bids by ours and bidder2, SettleEpoch (burn). -/
def rewardEpoch (m : Mkt) : SimM Bool := do
  say s!"== reward module {m.sym}: StartEpoch / SubmitBid / SettleEpoch =="
  let fM ← u64At m.mkt 304
  let ep := epochOf m 1
  setAcct { key := ep, owner := PREW, lamports := 1_600_000, data := bytesOf 104 }
  let q0 ← splAmt m.qv
  let code ← probeCode (ixStartEpoch m ep) [FRANK]
  if code == 408 then
    say s!"  GLUE LIMITATION: StartEpoch {m.sym} -> 408 (belowMinBatch) with F_m = {fM} > 0. Under this lean-svm's CPI model the core's nested SPL transfer (core -> SPL Token, dexVault -> quoteVault) is not visible in the reward frame's memory (cpiWriteWindowOf keeps only bytes of accounts the callee owns), so StartEpoch measures pulled = 0. Not a program refusal: the reward module is NOT exercised on this tree."
    modify fun st => { st with sigLog := st.sigLog.push "note | reward module not exercised (CPI model limitation)" }
    return false
  discard <| send s!"frank: StartEpoch {m.sym} (permissionless; pulls F_m = {fM} via core ClaimReward CPI)" (ixStartEpoch m ep) [FRANK]
  check s!"StartEpoch {m.sym}: pulled F_m exactly into the quote vault and opened a pot" ((← splAmt m.qv) - q0 == fM && (← u64At m.mkt 304) == 0 && (← u64At ep 48) == fM)
    s!"pulled {(← splAmt m.qv) - q0} F_m {fM} pot {← u64At ep 48} virtBids {← u64At ep 56}"
  for (who, kp, amt) in [("ours", OURS, 500_000), ("bidder2", BIDDER2, 250_000)] do
    let rc := bidOf who m 1
    setAcct { key := rc, owner := PREW, lamports := 1_700_000, data := bytesOf 120 }
    discard <| send s!"{who}: SubmitBid {amt} target atoms" (ixSubmitBid m ep rc kp (u amt)) [kp, rc]
  advance (EPOCH_SLOTS + 1)
  discard <| send s!"frank: SettleEpoch {m.sym} (permissionless; burns the bids)" (ixSettle m ep) [FRANK]
  say s!"  epoch {m.sym}: pot {← u64At ep 48} virtBids {← u64At ep 56} totalBids {← u64At ep 64} quotePaid {← u64At ep 72}; cfg rollover {← u64At m.rcfg 368} pendingClaims {← u64At m.rcfg 376}; escrow {← splAmt m.esc}"
  return true

def rewardClaims (m : Mkt) : SimM Unit := do
  let ep := epochOf m 1
  for (who, kp) in [("ours", OURS), ("bidder2", BIDDER2)] do
    let rc := bidOf who m 1
    let q ← u64At ep 48
    let vb ← u64At ep 56
    let tb ← u64At ep 64
    let b ← u64At rc 112
    let expect := if b > 0 && tb > 0 then q * b / (tb + vb) else 0
    let before ← splAmt (tokOf kp)
    let lam0 := (← acct kp).lamports
    let ok ← send s!"{who}: ClaimQuote {m.sym}" (ixClaimQuote m ep rc kp) [kp]
    let paid := (← splAmt (tokOf kp)) - before
    check s!"{who} ClaimQuote {m.sym} == floor(Q*b/(B+Bvirt)), receipt closed, rent back" (ok && paid == expect && (← acct rc).lamports == 0 && (← acct kp).lamports > lam0)
      s!"paid {paid} expected {expect} (Q {q} b {b} B {tb} Bvirt {vb})"
  say s!"  after claims {m.sym}: quote vault {← splAmt m.qv} = rollover {← u64At m.rcfg 368} + pendingClaims {← u64At m.rcfg 376}"

def ourOpen : SimM (List String) := do
  let ks := [("cross pfl", PFL_X), ("canary pfl", PFL_K), ("vault receipt", RCPT_V)] ++
    (MKTS.map fun m => [(s!"ins {m.sym} receipt", rcptIns "ours" m "ins"), (s!"buf {m.sym} receipt", rcptIns "ours" m "buf"), (s!"bid {m.sym}", bidOf "ours" m 1)]).flatten
  ks.filterMapM fun (n, k) => do return if (← acct k).lamports > 0 then some n else none

def finalReport (label : String) (wd : World) : SimM Unit := do
  say s!"\n== final balances and residual [{label}] =="
  let left ← splAmt VAULT_SPL.1
  say s!"  DEX vault SPL left {left}: C {← u64At DEX 96} I {← u64At DEX 104} R {← u64At DEX 112} F {← u64At DEX 120} B {← u64At DEX 128}"
  for m in MKTS do
    say s!"  {m.sym}: status {(← acct m.mkt).data.get! 4} insurance {← u64At m.mkt 184} insFronted {← u64At m.mkt 360} buffer {← u64At m.mkt 400} realizedPool {← u64At m.mkt 176} totalPosPnl {← u64At m.mkt 192} rewardAccrued {← u64At m.mkt 304} oiL {← u64At m.mkt 208} oiS {← u64At m.mkt 216}; pool totalShares ins {← u64At m.ins.1 16} buf {← u64At m.buf.1 16}; reward quote vault {← splAmt m.qv} (rollover {← u64At m.rcfg 368} pendingClaims {← u64At m.rcfg 376})"
  say s!"  vault totalShares {← u64At VAULT 152} (dead 1000); LP portfolio {← legsOf PV_PFL}"
  for (nm, pfl) in [("alice", PFL_A), ("bob", PFL_B), ("dave", PFL_D)] do
    let a ← acct pfl
    if a.data.size == 976 && a.owner == PCORE && byteArrayReadU32 a.data 0 == Percolator.MAGIC_PORTFOLIO then
      say s!"  {nm} (third party) portfolio: {← legsOf pfl}"
  let op ← ourOpen
  say s!"  ours: USDC {← splAmt (tokOf OURS)} (start 10000000000); our accounts still open: {op}"
  check s!"nothing of ours left open [{label}]" op.isEmpty
  conservation s!"final {label}" wd
  bucketSums s!"final {label}"

/-! ## Phase L: live oracle -/
def MK2 : List Pubkey := [BTC.mkt, ETH.mkt]

def vaultMkts (burn : Nat) : SimM (List Pubkey) := do
  if ← probe (ixVaultWithdraw VAULT RCPT_V OURS (tokOf OURS) PV_PFL PV.1 burn.toUInt64 MK2) [OURS] then return MK2
  if ← probe (ixVaultWithdraw VAULT RCPT_V OURS (tokOf OURS) PV_PFL PV.1 burn.toUInt64 []) [OURS] then return []
  return MK2

def phaseL : SimM Unit := do
  say "################ PHASE L: LIVE ORACLE ################"
  let wd ← setupWorld
  openOurs
  say "== third party alice: cross long 9 BTC / short 9 ETH (same side as ours: the AMM holds inventory for both) =="
  openThird "alice" ALICE PFL_A (40 * E6) [(BTC, true, 2 * E6), (ETH, false, 2 * E6)]
  say s!"  AMM LP portfolio: {← legsOf PV_PFL}"
  say s!"  (note: a same-side 9 + 9 for alice is refused 603 utilCapExceeded on top of our 31 + 31: the AMM is at ~1.7x LP equity)"
  say s!"  probe alice +9 BTC same side -> {← probeCode (ixTradeAmm BTC.mkt PFL_A ALICE PV_PFL CTX BTC.feed true (u (9 * E6)) (u (110 * E6)) 0 [ETH.mkt]) [ALICE]}"
  conservation "after opens" wd
  bucketSums "after opens"
  let mut rew : List Mkt := []
  for m in MKTS do
    if ← rewardEpoch m then rew := rew ++ [m]
  for m in rew do rewardClaims m
  conservation "after reward claims" wd
  say "== prices BTC +1% / ETH -1% (our cross gains); keepers refresh =="
  stepPrices [(BTC, 101 * E6), (ETH, 99 * E6)]
  crankAll
  conservation "after the move" wd
  bucketSums "after the move"
  say "== queue the pool exits (2800-slot delay) and the vault exit (all our shares) =="
  for m in MKTS do
    poolRequest "ours" OURS m "ins"
    poolRequest "ours" OURS m "buf"
    poolRequest "carol" CAROL m "ins"
  crankAll
  let shV ← u64At RCPT_V 72
  vaultRequest shV MK2
  say s!"  vault WithdrawVault before maturity -> {← probeCode (ixVaultWithdraw VAULT RCPT_V OURS (tokOf OURS) PV_PFL PV.1 shV.toUInt64 MK2) [OURS]} (expected: timer active)"
  say "== close our cross and the canary against the AMM (reduce-only), then flat withdraw + close =="
  closeAgainstAmm "ours cross" PFL_X OURS [(BTC, true, 31 * E6), (ETH, false, 31 * E6)]
  closeAgainstAmm "ours canary" PFL_K OURS [(BTC, true, 950_000), (ETH, false, 950_000)]
  crankAll
  flatWithdraw "ours cross" PFL_X OURS
  flatWithdraw "ours canary" PFL_K OURS
  conservation "after our trader exits" wd
  bucketSums "after our trader exits"
  say "== vault: wait for the request to mature; the 5 x IM gate with alice's inventory still on the AMM =="
  advance (VLT_DELAY + 1)
  crankAll
  say s!"  AMM LP portfolio: {← legsOf PV_PFL}"
  let shV ← u64At RCPT_V 72
  let c1 ← probeCode (ixVaultWithdraw VAULT RCPT_V OURS (tokOf OURS) PV_PFL PV.1 shV.toUInt64 MK2) [OURS]
  say s!"  full WithdrawVault {shV} with alice's inventory on the AMM -> {c1} (0 = admissible)"
  if c1 != 0 then
    discard <| send "frank: RequestVaultAmmExit (vault op 7, permissionless)" ⟨PVLT, [r VAULT, r PV_PFL, r PV.1, r PAMM, w CTX], ⟨#[7]⟩⟩ []
    say s!"  AMM ctx exitRequestSlot {← u64At CTX 320} exitUnlockSlot {← u64At CTX 328}"
    say "== alice (third party) closes against the AMM: reducing fills stay admissible during the exit cooldown =="
    closeAgainstAmm "alice" PFL_A ALICE [(BTC, true, 2 * E6), (ETH, false, 2 * E6)]
    crankAll
    say s!"  AMM LP portfolio: {← legsOf PV_PFL}"
  let shV ← u64At RCPT_V 72
  let capNow := (← u64At PV_PFL 88) + (← u64At PV_PFL 16)
  let liveNow := shV * capNow / (← u64At VAULT 152)
  let capLim := shV * (← u64At RCPT_V 120) / (max 1 (← u64At RCPT_V 88))
  say s!"  matured request: live value {liveNow} vs request-time cap {capLim}"
  if liveNow > capLim then
    say s!"  the request-time cap would pay {capLim} and leave {liveNow - capLim} in the LP portfolio for the 1000 dead shares (we are the only LP): cancel + re-request (README procedure)"
    discard <| send "ours: CancelWithdrawVault (vault op 6)" ⟨PVLT, [w VAULT, w RCPT_V, r OURS], ⟨#[6]⟩⟩ [OURS]
    crankAll
    let rq := if ← probe (ixVaultRequest VAULT RCPT_V OURS PV_PFL shV.toUInt64 []) [OURS] then [] else MK2
    vaultRequest shV rq
    advance (VLT_DELAY + 1)
    crankAll
  let mk ← vaultMkts shV
  let okV ← vaultWithdraw s!"ours: WithdrawVault {shV} (all; queued, matured)" shV mk
  check "vault receipt auto-closed (rent back)" (okV && (← acct RCPT_V).lamports == 0)
  say "== pool exits (requests matured) =="
  crankAll
  for m in MKTS do
    poolWithdraw "ours" OURS m "ins"
    poolWithdraw "ours" OURS m "buf"
    poolWithdraw "carol" CAROL m "ins"
  say "== alice withdraws and closes (third party) =="
  if ← legOpen PFL_A (← u64At BTC.mkt 8) then say s!"  alice still open: {← legsOf PFL_A}"
  else
    let cap ← u64At PFL_A 88
    if cap > 0 then discard <| send s!"alice: WithdrawCollateral {cap}" (ixWithdraw PFL_A ALICE (tokOf ALICE) cap.toUInt64) [ALICE]
    discard <| send "alice: close portfolio" (ixClose PCORE PFL_A ALICE ALICE) [ALICE]
  finalReport "phase L" wd

/-! ## Phase W: multi-bankrupt wind-down -/
def phaseW : SimM Unit := do
  say "\n################ PHASE W: MULTI-BANKRUPT WIND-DOWN ################"
  let wd ← setupWorld
  openOurs
  say "== third parties take the OTHER side: alice cross short 9 BTC / long 9 ETH (18x), bob short 5 BTC, dave long 5 ETH =="
  openThird "alice" ALICE PFL_A (100 * E6) [(BTC, false, 9 * E6), (ETH, true, 9 * E6)]
  openThird "bob" BOB PFL_B (30 * E6) [(BTC, false, 5 * E6)]
  openThird "dave" DAVE PFL_D (30 * E6) [(ETH, true, 5 * E6)]
  say s!"  AMM LP portfolio: {← legsOf PV_PFL}"
  let mut rew : List Mkt := []
  for m in MKTS do
    if ← rewardEpoch m then rew := rew ++ [m]
  conservation "after opens + reward epochs" wd
  say "== prices BTC +12% / ETH -12% with no liquidator running: alice bankrupt on BOTH markets, bob and dave on one each =="
  stepPrices [(BTC, 112 * E6), (ETH, 88 * E6)]
  for (nm, pfl) in [("ours cross", PFL_X), ("ours canary", PFL_K), ("alice", PFL_A), ("bob", PFL_B), ("dave", PFL_D), ("vault LP", PV_PFL)] do
    say s!"  {nm}: {← legsOf pfl}"
  conservation "after the move" wd
  say s!"== the feed dies: {MAX_STALE + 1} slots without a crank; permissionless wind-down =="
  advance (MAX_STALE + 1)
  for m in MKTS do
    discard <| send s!"frank: StartWindDown {m.sym}" (ixStartWindDown m.mkt FRANK) [FRANK]
  let all := [("alice", PFL_A), ("bob", PFL_B), ("dave", PFL_D), ("ours cross", PFL_X), ("ours canary", PFL_K), ("vault LP", PV_PFL)]
  for _ in [0:4] do
    for (nm, pfl) in all do
      for m in MKTS do
        let other := (MKTS.filter (·.sym != m.sym)).map (·.mkt)
        if ← legOpen pfl (← u64At m.mkt 8) then
          let alts := [ixClearDeadLeg m.mkt pfl, ixClearDeadLeg m.mkt pfl other]
          let mut ok := false
          for ix in alts do
            if !ok && (← probe ix []) then
              discard <| send s!"keeper: ClearDeadLeg {nm} {m.sym} (signers [])" ix []
              ok := true
          if !ok then
            for m2 in MKTS do
              if !ok && (← probe (ixRefresh m2.mkt pfl 2) []) then
                discard <| send s!"keeper: RefreshLeg probeBankrupt {nm} {m2.sym} (optFlag 2, signers [])" (ixRefresh m2.mkt pfl 2) []
                for ix in alts do
                  if !ok && (← probe ix []) then
                    discard <| send s!"keeper: ClearDeadLeg {nm} {m.sym} (after probe, signers [])" ix []
                    ok := true
          if !ok then say s!"  .. {nm} {m.sym}: not clearable this round, codes {← alts.mapM fun ix => probeCode ix []}"
  for m in MKTS do
    say s!"  {m.sym}: oiLong {← u64At m.mkt 208} oiShort {← u64At m.mkt 216} activeLegs {← u64At m.mkt 288} realizedPool {← u64At m.mkt 176} totalPosPnl {← u64At m.mkt 192} insurance {← u64At m.mkt 184} buffer {← u64At m.mkt 400}"
    discard <| send s!"keeper: ResolveMarket {m.sym} (signers [])" (ixResolve m.mkt) []
    say s!"  {m.sym}: resolved {← u64At m.mkt 272}/{← u64At m.mkt 280}"
  conservation "after resolve" wd
  bucketSums "after resolve"
  say "== ClaimResolved for every holder, arbitrary order (canary, vault LP, dave, ours cross, alice, bob), signers [] =="
  for m in MKTS do
    let mid ← u64At m.mkt 8
    let tot0 ← u64At m.mkt 192
    let rp0 ← u64At m.mkt 176
    let num ← u64At m.mkt 272
    let den ← u64At m.mkt 280
    let mut sumPaid := 0
    let mut allOk := true
    for (nm, pfl) in [("ours canary", PFL_K), ("vault LP", PV_PFL), ("dave", PFL_D), ("ours cross", PFL_X), ("alice", PFL_A), ("bob", PFL_B)] do
      let pp ← legPosPnl pfl mid
      let c0 ← u64At pfl 88
      let code ← probeCode (ixClaim m.mkt pfl) []
      if code == 0 then
        discard <| send s!"keeper: ClaimResolved {nm} {m.sym} (posPnl {pp})" (ixClaim m.mkt pfl) []
        let got := (← u64At pfl 88) - c0
        let exp := if den == 0 || pp == 0 then 0 else pp * num / den
        sumPaid := sumPaid + got
        if got != exp then allOk := false
        say s!"    {nm} {m.sym}: credited {got}, pro-rata floor(posPnl*num/den) = {exp}"
      else say s!"    ClaimResolved {nm} {m.sym}: not applicable (error {code})"
    check s!"{m.sym}: every claim == floor(posPnl*num/den) and sum(claims) <= totalPosPnl and <= realizedPool" (allOk && sumPaid ≤ tot0 && sumPaid ≤ rp0)
      s!"sum {sumPaid} totalPosPnl {tot0} realizedPool {rp0} (left in pool {← u64At m.mkt 176}, totalPosPnl now {← u64At m.mkt 192})"
  bucketSums "after claims"
  say "== our trader exits: flat withdraw + close =="
  flatWithdraw "ours cross" PFL_X OURS
  flatWithdraw "ours canary" PFL_K OURS
  for (nm, kp, pfl) in [("alice", ALICE, PFL_A), ("bob", BOB, PFL_B), ("dave", DAVE, PFL_D)] do
    let cap ← u64At pfl 88
    if cap > 0 then discard <| send s!"{nm}: WithdrawCollateral {cap}" (ixWithdraw pfl kp (tokOf kp) cap.toUInt64) [kp]
    discard <| send s!"{nm}: close portfolio" (ixClose PCORE pfl kp kp) [kp]
  say "== vault + pool exits queued on the RESOLVED markets =="
  say s!"  AMM LP portfolio: {← legsOf PV_PFL}"
  let shV ← u64At RCPT_V 72
  let rq := if ← probe (ixVaultRequest VAULT RCPT_V OURS PV_PFL shV.toUInt64 []) [OURS] then [] else MK2
  vaultRequest shV rq
  for m in MKTS do
    poolRequest "ours" OURS m "ins"
    poolRequest "ours" OURS m "buf"
    poolRequest "carol" CAROL m "ins"
  advance (VLT_DELAY + 1)
  let mk ← vaultMkts shV
  let okV ← vaultWithdraw s!"ours: WithdrawVault {shV} (all; queued, matured; markets resolved)" shV mk
  check "vault receipt auto-closed (rent back)" (okV && (← acct RCPT_V).lamports == 0)
  for m in MKTS do
    poolWithdraw "ours" OURS m "ins"
    poolWithdraw "ours" OURS m "buf"
    poolWithdraw "carol" CAROL m "ins"
  say "== reward claims after the wind-down =="
  for m in rew do rewardClaims m
  finalReport "phase W" wd

def main : SimM Unit := do
  let st0 ← get
  phaseL
  let stL ← get
  say s!"\nphase L: {stL.txs} transactions; FAILURES ({stL.failures.size}): {stL.failures}"
  set { st0 with c := st0.c }
  phaseW
  let stW ← get
  say s!"\nphase W: {stW.txs} transactions; FAILURES ({stW.failures.size}): {stW.failures}"
  say "\npost-burn signer audit (distinct signer sets after the burn point, both phases):"
  for e in ((stL.sigLog ++ stW.sigLog).toList.filterMap fun e => if e.startsWith "post-burn" then some ((e.splitOn "| signers ").getLast!) else none).eraseDups do
    say s!"  {e}"
  say s!"TOTAL: {stL.txs + stW.txs} transactions, FAILURES ({stL.failures.size + stW.failures.size})"
end BV

#eval show IO Unit from do
  let c0 : Chain := { accts := fun _ => none, slot := 1000, unixTimestamp := 1_760_000_000 }
  let t0 ← IO.monoMsNow
  let (_, _) ← (BV.main.run { c := c0 })
  IO.println s!"wall {(← IO.monoMsNow) - t0} ms"
