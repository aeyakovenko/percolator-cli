# Proof-ledger review: dae6a4c → accb07b (lean-svm 5a1e7ed → 59816bd → d28cc60 → 5b2e20c)

This review covers one upstream commit:

- **accb07b** "Pin lean-svm 5b2e20c, prove bounded-read gap witness, and adopt single-table caller recovery".
  - It changes proofs and docs only. `git diff dae6a4c accb07b -- Percolator/ ':!Percolator/Verify'` is empty.
  - Proof files: `InsuranceContract` (+28), `PromiseWindDown` (+4), `RefineWindDown`, `PromiseInsBufDelayedExitFwd`
    and `PromiseInsBufWithdrawFwd` (−26 net).
  - lean-svm moves from 5a1e7ed to 5b2e20c:
    - d28cc60 "Prove query reads against mapped account lengths on every path" holds the #235 work.
    - 59816bd and 5b2e20c are CPI caller-record work (`CalleeOrdered`, `CalleeImage`, `CalleePacket`). We read these as a
      stat only, apart from the two lemmas that accb07b uses.
    - Every lean-svm change is under `LeanSVM/Verify/`. `Runtime.lean` and the compiler are untouched.

```
LEDGER dae6a4c:  21 same, 0 changed, 0 missing-unreviewed, 196 replaced-ok, 543 replaced-WEAKER   (REVIEW-dae6a4c)
LEDGER accb07b:  21 same, 0 changed, 0 missing-unreviewed, 196 replaced-ok, 543 replaced-WEAKER   (before = after; 0 restored, 0 weakened)
```

Date: 2026-12-19. This review is read-only:
- `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c` and `/home/ubuntu/build-tree/read-lean-svm`;
- the ledger indexer.

Nothing was built. No Lean was compiled, and nothing was run on an SVM.

Abbreviations: `Q` = lean-svm `LeanSVM/Verify/Query.lean`, `QU` = `QueryUpdate.lean`, `QD` = `QueryDecode.lean`,
`W` = `World.lean`, `AR` = `AccountRegion.lean` (all at 5b2e20c); `IC` = `Percolator/Verify/InsuranceContract.lean`,
`IM` = `Percolator/InsuranceModule.lean`, `AIS` = `Percolator/Verify/AbstractInsuranceSpecs.lean` (all at accb07b).

## Result

**#235: partly fixed.**

**What is fixed: the Query layer.**
- The Query DSL's reads are now bounded by `data_len`.
- Any handler verified through `Query.Update` or `ByteUpdate` must prove that every read on every executed path,
  including rejection paths, lies inside the account's data.
- RequestWithdraw (op 4) and Core StartWindDown (op 14) discharge this obligation.
- A witness shows that the pre-dae6a4c RequestWithdraw market probe cannot discharge it on a reaped market.

**What is not fixed: the SVM model.**
- The model still gives total reads, and nothing proves that a load past `data_len` faults. Upstream says so in
  PROOFS.md:1575-1576: "The general `SvmState` memory model still gives total reads."
- Withdraw (op 2) and every other `SolanaM` handler (vault, reward, Core) carry no read-bound obligation. An unguarded
  Withdraw would still verify.
- The ELF transfer still assumes `CheckedCursorRuntimeObligations`. That is upstream's own statement (PROOFS.md:1576). lean-svm has discharge lemmas (`StrictElfDischargeCursor.lean:133`); we did not check whether Percolator applies them.

**The #235 done-criterion:**
- Met for RequestWithdraw, in the weaker "¬ bounded" form.
- Not met for Withdraw.
- Not met in the "fault lemma" form.

## 1. Model (Q1): does 5b2e20c fault past `data_len`?

**No. The model does not fault. The proof interface stops promising anything past `data_len`, and the Query layer now has
to prove it never reads there.**

| Item | Before (5a1e7ed) | After (5b2e20c) |
|---|---|---|
| `Query.Fits` | `abbrev Fits (off) (width) := off.toNat + width ≤ ABI.maxPermittedDataIncrease.toNat`. It depended on neither the account nor `data_len`. | Q:25 `def Fits (x : Inputs ι) (i : ι) (off : UInt64) (width : Nat) : Prop := AccountRegion.fits (UInt64.ofNat (x.acct i).data.size).toNat off.toNat width`, i.e. `off + width ≤ data.size` (AR:19). |
| `Decodes` (Q:68) | `byte` / `tag` / `word : ∀ i o, Fits o n → load… = .ok (byteArrayRead…)`, which covered the growth window. | The same fields, now under `Fits x i o n`. `key` now needs `Key.fits x k` for `.field`. There is no promise past `data.size`. |
| `Query` structure | `valid : Decodes … → run p s = result s (eval x)` | Q:90 adds `bounded : Inputs ι → Prop`. Q:91 is `valid : ∀ {x p s}, Decodes len x p s → bounded x → run p s = result s (eval x)`. `bind` threads bounded along the executed path: `q.bounded x ∧ ∀ a, q.eval x = .ok a → (f a).bounded x`. `branch` takes only the taken side. `byte` / `tag` / `word` contribute `Fits x i o n`. |
| `Update.Bounded` / `ByteUpdate.Bounded` | — | QU:41 is `∀ x, len.toNat ≤ x.ix.size → u.read.bounded x` (every input). QueryByte.lean:26 is the analogue. These are **required premises** of `Update.verifySlots` (QU:122), `Update.verify` (QU:164) and `ByteUpdate.verify` (QueryByte.lean:68). `QD.run_eq` (QD:103) takes the per-query `q.bounded x` instead. |
| `serializeTx_data_byte_padded` | W:838 covered every `i < data.size + maxPermittedDataIncrease` and read 0 past the data. | **Deleted.** `serializeTx_data_byte` (W:839) now covers `i < data.size` only. `QD.decodeSlots` now gets its data bytes from `(fact i).data` (`slotFacts`), which is in-bounds only. |
| Negative lemma | — | Q:190 `empty_word : (x.acct i).data.size = 0 → ¬ (word i 0).bounded x` ("No part of the growth reserve is readable"). |
| `AccountRegion` (new, AR) | — | Defines mapped vs reserved, `load` (AR:22, `off + width ≤ mapped`), and `store` with grow-to-limit for writable, owned accounts. Its only consumers are `Q.Fits` (through `AR.fits`), `Fits.load` (Q:31) and `Safe.stores` (QU:50). **It is not wired into execution:** `Runtime.lean` is not in the diff, and `loadU64` is still `rawLoadU64 (ptr + off)` (Runtime.lean:4014). |

**What is unchanged and still total:**
- `slotByte` still returns `0` past the data: `else if off < 88 + data.size then byteArrayRead data (off - 88) else 0`
  (W:337-338).
- `readAccsMem_at` (W:515) is `private`. Raw `SolanaM` proofs reach these bytes through `rawLoad*` on the serialized state.
- Any proof that unfolds raw memory, rather than going through `Decodes`, can still show a past-`data_len` load
  succeeding with 0. `marketCash_run` is the live example (§2).

**So "bounded-read gap witness" means:**
- the Query bridge now refuses unbounded reads;
- `unguardedMarketNav_unbounded` shows the old pattern is refused.

It is not a model of the SIMD-0460 fault. #235 asks 1 and 2 are done for the Query layer only: the growth clause is
dropped from `Fits`, `Decodes` and the serializer lemma. Ask 1 ("a load past it is an error") is not done.

## 2. Handlers (Q2): re-proved against the bound?

| Handler | Path | Read-bound obligation at accb07b |
|---|---|---|
| Op 4 `RequestWithdraw` (`requestAction` / `quote`, IM:796-840) | `Query.Update.verifySlots … (request_bounded _)` (`PromiseInsBufDelayedExitFwd.lean:276`) | **Yes.** `request_bounded` (IC:176) is `(requestAction k).Bounded` over all inputs, proved by `svm_query_bounds`. By hand-read: every pool read follows `size pool >= InsPoolOff.size`, every receipt read follows `size receipt == InsRecOff.size`, and the market tag / word / `navQuote` reads sit inside `branch (owner && size mkt >= MktOff.size)`. That agrees with the proof; **not built by us**. |
| Core op 14 `StartWindDown` (`windDownAction`) | `windDownAction.verify layout bounded …` (`RefineWindDown.lean:45`) | **Yes**, through `PromiseWindDown.bounded` (`PromiseWindDown.lean:30`). |
| Op 5 `CancelWithdraw` (`RecordAction`) | `Record.verifySlots` | **No obligation**: `RecordAction` gained no `bounded` premise. It is length-safe by construction: `SolanaM.require (dataLen == size)` precedes the magic load (lean-svm `RecordAction.lean:31-32`). |
| Op 2 `Withdraw` (`handleWithdrawK` / `marketCash`, IM:643) | Raw `SolanaM` | **No obligation.** `marketCash_run` (AIS:15) is unchanged. It is a total value equation for **any** `SvmState`: `.ok (if eligible && s.readU32 (m+magic) == … then s.readU64 (m+off) else 0)`, built from `rawLoadU32` / `rawLoadU64`. The pre-dae6a4c body hoisted every load of the `&&` chain, and it had the same value equation: REVIEW-dae6a4c found every Withdraw row `stmt_same` across the fix. So an unguarded Withdraw still verifies. |

**Done-criterion: "the unguarded pre-dae6a4c handler should fail to prove its success claim on a closed market"**
- `unguardedMarketNav` (IC:247) is a hand-written replica, not the real old handler.
  - It **matches** the 20b21d9 `quote` market probe: `same owner && size >= MktOff.size && tag magic == … && word
    marketId == …` feeding `branch … navQuote 0` (20b21d9 IM:816-822).
  - Nothing uses it.
- `unguardedMarketNav_unbounded` (IC:254): on a 0-byte market the probe is `¬ bounded`.
- `reaped_market_bounded_gap` (IC:263) pairs that with `request_bounded` for `c.accts mkt = none` and `9 ≤ ix.size`.
- **Inferred:** the old RequestWithdraw could not obtain `Update.Bounded`, so it could not use `verifySlots`. The witness
  lemmas cover only the probe fragment, not the whole old `quote`. That is the **Request half of the criterion, in
  "¬ bounded" form**. It is not a lemma that the old handler's `run` faults.
- **The Withdraw half of the criterion is not met.** The #234 / #235 Withdraw fix is still distinguishable only by the
  svm-runner test 75 on `mainnet_svm()`.

## 3. Other unguarded patterns (Q3)

**Not addressed.** There is no program change, so all of these are still unguarded and all are `SolanaM`. None of them
gets a read-bound obligation:
- PV Op 9 `dex.quoteMint` and `vaultPfl.totalIm`;
- PV Ops 3 and 4;
- `RewardModule` SubmitBid `targetEscrow`;
- Core `CloseAccount` (magic before `dlen`).

The REVIEW-dae6a4c §1 analysis stands: in honest flows these only change the error code. A future handler with the same
pattern would still verify unless it is written in the Query DSL.

## 4. Single-table caller recovery (Q4, #228 / #230)

What changed in `PromiseInsBufWithdrawFwd.lean`:
- A new `withdrawRoute : Fin 7 → Fin 10 × UInt8 × UInt8` (:399) lists the 7 forwarded Core accounts as (caller slot,
  writable, signer).
- `callIndex`, `Entry.callHeaders`, `call_geometry`, `PoolSigner.staged`, `fundedSite_of_ledger` and
  `CoreCaller.ready` re-index through it.
- `linked_withdraw` takes the market and destination lengths from lean-svm `AccountImage.of_input`. The private
  `tokenLength` is deleted.
- A new `withdraw_forwarded` (:756) combines `Forwarded.of_ordered` with `Forwarded.route_entry` and
  `AccountImage.of_input`.

**Premises removed from public theorems: none.**
- Signatures that changed: only the private `callIndex` (a stronger form), the new `withdrawRoute` and the new
  `withdraw_forwarded`.
- Signatures that did not change: `linked_withdraw`, `delayed_settlement`, `Settlement.of_inputs`, `DebitInputs`,
  `CoreCaller.ready`. Their diff hunks are proof bodies only.
- The ledger agrees: 0 rows moved.

**`withdraw_forwarded` has no caller.** `git grep` finds only its definition. This is the same "lemma with no caller"
shape as #228 item 1. It also takes mid-run premises: `wire` on the CPI states `v` / `u`, `priv`, and the marshal
`run`. That is #228 item 2 again.

What this means for the two issues:
- **#228:** neither ask is met. `linked_withdraw` / `delayed_settlement` still take `CoreReady →` and `FundedSite →`, and
  `DebitInputs` / `Checks` are still mid-run states.
- **#230 (vault path):** untouched.

The 10 insurance / buffer exit rows stay WEAKER. The change is a −26 LOC tidy-up plus one unused lemma.

## 5. ELF (Q5)

- **No pin changed.** No program file changed, and no `TypedCertified*` file is in the diff.
- The lean-svm compiler did not change: everything in 5a1e7ed..5b2e20c is `LeanSVM/Verify/*`.
- The insurance ELF is still 27,944 B / `2e5dab47…c40b`. The other 11 pins are as in REVIEW-dae6a4c §2.
- **Inferred, not built:** a deployment at accb07b would be byte-identical to dae6a4c. The `run` projections of the Query
  primitives (`Query.lean` is program-side code even though it sits under `Verify/`) are textually unchanged, and no pin
  moved.

## 6. Ledger (Q6)

- The checker at `origin/main` = accb07b reports **21 same, 0 changed, 0 missing-unreviewed, 196 replaced-ok, 543
  replaced-WEAKER**. Nothing moved, so there is nothing to restore or weaken.
- This review refreshes reasons only (`make_replacements.py`, section `dae6a4c..accb07b`). Verdicts and pins are
  unchanged:
  - **3 request-side rows** (`ins_requestWithdraw_dispatch_exists`, `handleRequestWithdrawK_exists`,
    `ins_cancel_request_exists`): their SIMD-0460 note now records that the request path is read-bounded through
    `request_bounded` and the `Update.Bounded` premise, and that the memory model is still total.
  - **9 Withdraw backward rows**: they now record that Withdraw is outside the bound, because `marketCash_run` is still
    total.
- `replacements.tsv` is regenerated with pins at accb07b, and the checker totals are unchanged.

**LOC** (`wc -l` over `Percolator/**/*.lean`):

| | dae6a4c | accb07b | Change |
|---|---|---|---|
| Verify | 42,752 | **42,760** | +8 |
| Implementation | 13,144 | 13,144 | 0 |

- Verify is 2,760 over the 40K goal. README says 42,762, so it overstates our count by 2.
- The README implementation figure (13,114) is still unreconciled with our 13,144.

**Forbidden constructs.** The added lines contain no `sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` /
`extern` / `unsafe`.

## 7. Verdict and asks

1. **#235: partly.** Keep it open. Our suggested residual text, for the user to post if they choose:
   - **Done:** the Query layer reads only `[0, data_len)` (Q:25, Q:68, Q:91, QU:41). The padded serializer lemma is
     gone. Op 4 and op 14 prove `Bounded`, and the pre-dae6a4c request probe provably cannot (IC:254 / IC:263).
   - **Remaining (lost guarantee: no theorem rules out a past-`data_len` read in `SolanaM` handlers):**
     - Withdraw `marketCash_run` (AIS:15) and every vault, reward and Core handler use total raw loads
       (W:337-338 `slotByte`; Runtime.lean:4014 `rawLoadU64`).
     - An unguarded Withdraw still verifies.
   - **Ask:**
     - (a) Give `SolanaM` data loads a mapped-length precondition, or a fault: wire `AccountRegion.load` into the
       `rawLoad*` path for the input region. Then `marketCash_run` can state "no market load when ineligible".
     - (b) Or port Withdraw to `Query.Update` so that it inherits `Bounded`.
     - (c) A lemma that a load past `data_len` returns `.err` on the model state.
2. **#228:** still open. The single-table refactor removes no public premise, and `withdraw_forwarded` (:756) is unused.
3. **No new distinct finding.** Every residual belongs to #235 or #228. No user-money gap: the program and ELF are
   unchanged since dae6a4c.

## Files

- `proof-ledger/REVIEW-accb07b.md` (this file).
- `proof-ledger/make_replacements.py`: new section `dae6a4c..accb07b`, with 12 reasons refreshed (3 request, 9 Withdraw),
  0 restored and 0 weakened.
- `proof-ledger/replacements.tsv`: regenerated, with pins at accb07b.
