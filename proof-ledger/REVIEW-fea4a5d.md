# Proof-ledger review: 7666726 → fea4a5d (lean-svm fb595e2 → 4674001)

One upstream commit on origin/main:

- **fea4a5d** "Validate permissionless Core wind-down against a functional contract" (parent 7666726). The commit
  says it "Advances #232 and #231". The lean-svm pin moves fb595e2 → 4674001 through two commits:
  - 2f2e81d "Share the nested CPI admission check and single PDA forward proof";
  - 4674001 "Validate functional handler contracts against serialized slots and atomic commit".

```
LEDGER 7666726: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (previous review)
LEDGER fea4a5d: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (before and after this review)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`. Nothing was built. Line numbers are at fea4a5d / 4674001.

Abbreviations:

| Short | File |
|---|---|
| `HC` | lean-svm `LeanSVM/Verify/HandlerContract.lean` |
| `HS` | lean-svm `LeanSVM/Verify/HandlerStore.lean` |
| `PWD` | `Percolator/Verify/PromiseWindDown.lean` |
| `RWD` | `Percolator/Verify/RefineWindDown.lean` |
| `ASS` | `Percolator/Verify/AbstractSimpleSpecs.lean` |
| `IBW` | `Percolator/Verify/PromiseInsBufWithdrawFwd.lean` |

**Result.**

- **#232: on track in statement shape, not yet in proof economy.** This is the first handler (Op 14, a one-byte
  store) with a promise over a functional model:
  - `WindDown.permissionless` (PWD:34) has only pre-state premises and no `SvmState`.
  - A whole-account-DB refinement theorem backs it: `windDown_refines` (RWD:139).
- **Refinement is not proved once.** The generic part in lean-svm, `Contract.refines` (HC:230), covers only commit,
  rollback and reaping. Its premise `Validates` is the per-handler SolanaM proof, about 100 LOC (RWD:35-137) for the simplest
  handler in Core. That is not "one line per handler".
- **No ledger row restored or remapped.**
  - The 33 S09 WEAKER rows stay WEAKER. Their residual is refreshed.
  - The op14, op16 and op19 rows (EQUIVALENT) get refreshed file:line.
- **Verify grows to 42,267 LOC (+100)** in 100 files, now 2,267 over the 40K goal:
  - Op 14 alone: +147, with the old proof kept.
  - The #231 `Admitted` / `signed_one` dedup: −47.
- **lean-svm:** `CheckedDispatch`, `CertifiedAdmissibility`, `World` and `Compiler/*` are untouched. The changes are
  additive (`HandlerContract`, `HandlerStore`, `CpiStaging.signed_one`) or an equivalent fold (`Admitted`).
- **No forbidden construct, no new WEAKER statement, and no new distinct issue.** Three follow-up asks fit #232 (§8).

## 1. What the "functional contract" is (Q1)

It is **defined in lean-svm** and **instantiated in Verify**.

**lean-svm, HC** (243 LOC, new; namespace `LeanSVM.Verify.HandlerContract`):

| Item | Line | Content |
|---|---|---|
| `Contract` | :24 | DSL with six constructors: `require (Bool)`, `signed key`, `store key offset bytes`, `transfer src dst lamports`, `seq`, `invoke childScope body` |
| `apply` | :49 | Functional step on `AccountDb := Pubkey → ChainAcct` |
| `Enabled` | :59 | Requires on the entry snapshot: require = true; signer ∈ scope; store needs writable, owner = program and fit; transfer needs src ≠ dst, both writable, src owned, no underflow / overflow; invoke needs `Scope.grants` |
| `commit` | :168 | Read-only keys keep their exact `c.accts` entry. A writable key with 0 lamports is reaped (`none`) |
| Generic facts | :73, :87, :110, :132, :161, :174 | `metadata` (key / owner / executable / size never change), `readOnly`, `foreign_data`, byte `frame` (`Writes`), `close_balance` / `close_reaped` |
| `Encodes c s db t` | :180 | Every writable non-dup serialized slot in `t` decodes to `db key` |
| `commit_eq` | :192 | `Encodes` ⇒ `(commitTx c metas signers t).accts = a.commit s c` |
| `Validates` | :205 | Inductive. `.ok`: Enabled ∧ Encodes. `.err`: ¬Enabled |
| `Outcome` | :221 | `(success ↔ Enabled) ∧ accounts = if success then commit else c.accts` |
| **`refines`** | :230 | `Validates a pda s c (prog ACC_MEM_LO (serializeTx …)) → Outcome … (executeChainTxn c s.program prog s.metas s.signers ix).accts` |

**lean-svm, HS** (137 LOC, new):

- `patch_eq` (HS:27) and **`Contract.encode_store`** (HS:96).
- `encode_store`: given a `MemStackOr` frame on one field span and the written bytes, it yields `Encodes` for a single
  `store` on any canonical slot. It needs `∀ j, nonDup j`, so the transaction has distinct keys.
- There is no encoder for `seq`, `transfer`, `invoke` or a multi-store handler.

**Verify (instantiation):**

- PWD:15 `contract c k := seq (require (ready (c.acctOrEmpty k) c.slot)) (store k statusOff [STATUS_WINDDOWN])`.
- PWD:10 `ready` = size ∧ magic ∧ ACTIVE ∧ `lastOracleSlot + maxStaleness < slot`.
- PWD:8 `scope` = one writable market, no signers.

**Generic vs per-handler.** `refines` is generic, but it is the cheap half (≈10 lines over `commit_eq`). Its premise
`Validates` is the whole compiled-refinement obligation, proved **per handler** in `validate_windDown` (RWD:119). That
proof consists of:

- **`windDown_forward` (RWD:48, about 50 LOC).** It is the old `op14_startWindDown_constructive` symbolic execution,
  moved: `S.facts`, `fwd_getClockSlot`, `S.room`, `dp₀`, `svm_chain_fwd`, clock arithmetic. It adds a byte-level
  `MemStackOr` frame on the status byte (`WoundDown`, RWD:35).
- **`windDown_enabled` (RWD:100, about 20 LOC).** This is the new backward half, success ⇒ Enabled. It reuses the
  backward spec `ASS.startWindDown_checked` (ASS:96), split out of `startWindDown_effect` and now free of `Funded`.
- **`encode_store` glue (RWD:128-133).**

So the contract is **validated against the hand-written handler**. It is not generated from the contract, and no
theorem says "a contract-built SolanaM handler refines its contract". This is the AnTT `Serial.runB-refines` /
#232 ask (1) item that is still missing.

**Premises of the refinement as instantiated** (`windDown_refines`, RWD:139):

- `S : LocalTxSetup c [⟨mkt, true⟩] [] ix pid`. This is PRE: account sizes ≤ MAX, count, packet size, distinct keys
  (lean-svm `ConstructiveChainAuto.lean:88`).
- `tag : 0 < ix.size ∧ ix[0] = startWindDown`.

There is no `Funded`, Inv, mid-run or post-state premise. **This is the cleanest compiled-statement premise set in the
tree.** The conclusion is over `executeChainTxn … .accts` (whole DB, including padding, rollback and reaping), not over
`SvmState`.

**Scope limit.** The theorem covers only the canonical transaction shape (exactly one writable account, zero signers).

- The backward safety direction for *arbitrary* metas and signers (an attacker adding accounts or signers) still comes
  only from `startWindDown_checked` / `startWindDown_effect` (ASS:96/118, `AgaveTxBounds`, any shape).
- `Outcome`'s iff does not replace them, because `Scope` is fixed by the instantiation.

## 2. Is the wind-down promise stated over the model? (Q2)

**Yes for the new promise. No for the ledger-pinned forward theorem.**

`WindDown.permissionless` (PWD:34):

- **Premises:** `c.accts k = some a`, `a.owner = pid`, `a.lamports ≠ 0`, size, magic, ACTIVE, stale. All are pre-state.
  There is no `SvmState`, `SolanaM`, stack, offset or nested-run state.
- **Conclusion:** `enabled c pid k ∧ (contract c k).commit (scope pid k) c k = some {a with data := patch …}`.
- This meets #232 "done when" items 1 and 2 for this theorem.
- **It is close to the definition unfolded** (proof: `rw [eligible]; simp …`). The user promise lives in the contract
  definition, `ready` plus one `store`, so the contract is the spec. That is the intended architecture, but the promise
  carries little independent content until a trace / Inv layer consumes it. No such consumer exists: nothing in the tree
  uses `windDown_refines`, and `permissionless` is used only for `.1` in op14.
- **No Inv.** Neither theorem mentions a global invariant. #232's "model + `Inv`" half is not exercised.

`op14_startWindDown_constructive` (RWD:149, ledger pin, statement unchanged):

- It still concludes `Core.dispatch ACC_MEM_LO (serializeTx …) = .ok () t ∧ P.Step … ∧ …`. That is SolanaM-level.
- It still takes `funded : Funded c M₁`.
- It is *not* derived from `windDown_refines`. It reruns `windDown_forward` and `constructive_local_step` to get the
  `AgavePolicy` step.
- It moved from a `Promise*` file into `RefineWindDown.lean`. #232's path-based criterion ("no `Promise*` theorem
  mentions `SvmState`") improves by **relocation**, not by restatement.
- `PromiseCoreWindDownFwd.lean` still holds op16 and op19 at the SolanaM level.

## 3. Ledger verdicts (Q3, Q5)

- **No row is restored.**
  - The 33 S09 WEAKER rows cover Op 10 probe, Op 13 losing/mixed, Op 16 `totalPosPnl = 0`, the Op 17 sweep, the Op 7
    outage withdraw, composed drain → resolve → claim, genesis-to-exit and the multi-market outage exit.
  - None of these handlers is touched.
  - Op 14 forward existence already had a pin, row `op14_startWindDown_constructive` (EQUIVALENT since b238c4d).
- **Remap test.** Is there an unconditional pre-state-only theorem implying an old statement?
  - `windDown_refines` + `permissionless` gives success and the exact committed DB for Op 14.
  - It does not give the old conclusion's `P.Step` (`ProgramAgaveStep`) conjunct.
  - So it does not imply `op14_startWindDown_constructive`, and nothing is remapped. It is recorded as a stronger
    companion in the op14 row reason.
- **Residual refresh** (`make_replacements.py`, section `7666726..fea4a5d`):
  - The 33 S09 WEAKER rows get the prefix "NOT restored; Op 14 contract only; nothing consumes `windDown_refines`".
  - op14 gets its move to RWD:149 noted. op16 (:345 → :262) and op19 ×2 (:136 → :53) are position-only.
- **The regenerated `replacements.tsv` was diffed** against 7666726's on `old_name`, `new_names`, `verdict` and
  `reviewed_fp`. There are 0 differences in 739 rows. 37 reasons changed, plus the pin stamp.
- `check fea4a5d` gives 21 / 0 / 0 / 193 / 546, before and after.

## 4. Public statement diff (indexer, 7666726 → fea4a5d)

- **Removed public theorems: none.**
  - `dispatch_route` and `windDownMetas` moved to RWD in the same namespace.
  - The public `structure WoundDown (m m')` (old PromiseCoreWindDownFwd:50) was replaced by a private `structure WoundDown (s t p m)` (RWD:35). A grep at fea4a5d finds no
    external user.
- **Added (6):**
  - `AbstractSimpleSpecs.startWindDown_checked`;
  - `WindDown.eligible`;
  - `WindDown.permissionless`;
  - `PromiseCoreWindDownCranksFwd.validate_windDown`;
  - `PromiseCoreWindDownCranksFwd.windDown_refines`;
  - `TypedInsCpiForward.withdrawRights`.
- **Statement text changed (1):** `TypedInsCpiForward.cpiWithdrawInsurance_exists`. Its 9-line callee premise was
  folded into lean-svm `Admitted s u call`, an `abbrev` with `registry := none` (CpiInvokeAuto:4456). This is
  EQUIVALENT by unfolding.
- **Fingerprint moved with unchanged text (8):**
  - `PromiseInsBufWithdrawFwd`: `paying_withdraw`, `CoreCaller.ready`, `fundedSite_of_ledger`, `Settlement.of_inputs`;
  - `PromiseVaultPayFwd`: `paying_transfer`, `linked_withdraw`, `delayed_settlement`;
  - `TypedVaultCpiForward.transfer`.
  - Per `explain_tdeps`: the four IBW theorems move only through `CoreReady` (7d7ad4bc3049 → 375744a38416; its `callee` field, IBW:440, now uses lean-svm `Admitted`); the four vault theorems move only through the vault-local `Admitted` (GONE). All are attributable to `CoreReady.callee` (IBW:440) and the vault-local `def Admitted` becoming the lean-svm
    `abbrev Admitted` (definitionally equal; the `registry` argument defaults to `none`).
  - None is a ledger pin.
- **`startWindDown_effect` (ASS:118):** the statement is identical, and it is now proved via `startWindDown_checked`.

## 5. LOC (Q4)

**Verify: 42,167 → 42,267 (+100)**, measured with `git grep -c ""` over `Percolator/Verify/*.lean`, in 100 files (+2).
PROOFS states the same figure.

| Change | LOC |
|---|---|
| Op 14 cluster: `RefineWindDown` +172, `PromiseWindDown` +47, `AbstractSimpleSpecs` +11, `PromiseCoreWindDownFwd` −83 | **+147** |
| #231 dedup: `TypedInsCpiForward` −19, `TypedVaultCpiForward` −24, IBW −4 (`Admitted` / `signed_one` now in lean-svm) | **−47** |

- **lean-svm:** +439 / −117.
  - `HandlerContract` +243 and `HandlerStore` +137 are new generic code.
  - `CpiStaging.signed_one` adds +33.
  - `CpiInvokeAuto` is +25 / −117 (−92 net), from the `Admitted` fold (12 occurrences at 4674001: the definition plus 11 uses) (verified: the diff is only that fold).
- **Op 14 duplicates rather than reduces.** The handler now has four overlapping compiled statements:
  - `handleStartWindDown_spec` / `startWindDown_effect` (backward, with `Funded`; still used by
    `PromiseCoreWaveHandlersSimple:236,789` and `compiled_startWindDown_needs_stale_oracle`);
  - `startWindDown_checked`;
  - `windDown_refines`;
  - `op14_startWindDown_constructive` (forward, with `Funded`, not via `refines`).
  - The old forward proof body was moved, not deleted.
- **Extrapolation.** At about +147 per handler for a one-byte store, the contract route would grow Verify unless:
  - `Validates` comes from a generic lemma, not per-handler symbolic execution, **and**
  - legacy specs are retired once a handler is refined, subject to the tx-shape caveat in §1.
- **The #231 part is a real, pure reduction.**

## 6. lean-svm fb595e2 → 4674001

| Commit | Files | Effect on Percolator |
|---|---|---|
| 2f2e81d | `CpiInvokeAuto` (`abbrev Admitted` :4456, folded into 11 uses), `CpiStaging.signed_one` (:198) | EQUIVALENT fold + additive shared proof |
| 4674001 | `HandlerContract` (new), `HandlerStore` (new), `Verify.lean` (+import) | additive |

- **Untouched:** `CheckedDispatch`, `Compiler/CertifiedAdmissibility`, `World` and every `Compiler/*` file. The
  whole-range `--stat` lists only the 5 files above.
- **ELF.** `Contract.refines` is stated over the Lean entrypoint (`prog ACC_MEM_LO (serializeTx …)`). No composition with
  the certified-ELF path exists yet. PROOFS says: "This result concerns the Lean entrypoint. The certified binary has
  separate replay requirements."
- **Forbidden constructs:** none were added in either repo. A grep of the added lines for
  `axiom`/`sorry`/`admit`/`native_decide`/`unsafe`/`partial def` returns 0 in each.

## 7. #232 progress table

| #232 ask | Status at fea4a5d |
|---|---|
| (1) Contract DSL in lean-svm | **Started.** `Contract` covers require / signed / store / lamport transfer / seq / invoke. `metadata` (HC:73) fixes owner, executable and data size, so create / assign / realloc / close-by-assign and SPL-token effects are not expressible. `invoke` has no CPI semantics or encoder. |
| (1) One generic refinement theorem | **Partial.** `refines` is generic for commit / rollback / reaping. `Validates` (the SolanaM ↔ contract part) is per handler, about 100 LOC for Op 14 (RWD:35-137). Only `store` has an encoder. |
| (1) ELF ∘ SolanaM ∘ contract | Not started (Lean entrypoint only). |
| (2) Generic facts once | Frame / readOnly / foreign_data / close / reaping: **yes**, in HC. CPI boundary replacing `CoreRely`, nested success replacing the three copies, and the funded-ledger trace: **no**. `Admitted` is shared, but it is still a MID premise (#230 unchanged). |
| (3) Promises over model + Inv | **1 of 21 Core handlers** (Op 14). No `Inv`, and no trace / exit-game consumer. |
| Done-when: no `Promise*` mentions `SvmState` | Improved only by moving op14 to `Refine*`. `PromiseCoreWindDownFwd` (op16/op19), `PromiseInsBufWithdrawFwd` and the others are unchanged. |
| Done-when: per-handler refinement is one line | **No.** `validate_windDown` plus its private helpers is about 100 LOC (RWD:35-137). |
| Done-when: Verify LOC drops | **No.** +100. |

**Verdict.** The direction is right, and the commit is a genuine first step toward #232:

- the contract model is in lean-svm;
- the promise has pre-state premises only;
- the refinement theorem has PRE-only premises and an iff plus whole-DB conclusion.

It is **not yet on the #232 economy path.** The expensive part (SolanaM ↔ contract) is still per handler, and the old
per-handler statements are kept, so LOC grows. The decisive next step is a generic `Validates` derivation, from a
contract-built handler or a symbolic-execution tactic that discharges `Encodes` for `seq` / multi-store. Until then each
new handler adds about 150 LOC.

## 8. Open items (no new issue; all fit #232 / #231 / #228)

1. **#232 (1):** derive `Validates` generically. That means `encode_seq` / multi-store / `transfer` encoders plus a
   generated- or validated-from-contract lemma, so the per-handler refinement is one line. Without it the per-handler
   symbolic execution (`windDown_forward`) is just relocated.
2. **#232 duplication:** once a handler has `refines`, derive or retire the legacy statements:
   - derive `op14_startWindDown_constructive` from `windDown_refines` plus a generic `Outcome → ProgramAgaveStep`
     bridge (none exists: at 4674001 only HC and HS mention `HandlerContract`; `OpContractAuto.refines_star` is the older, unrelated per-opcode contract; `executeChainTxn_of_ok`, ChainLiveness:368, is the obvious base);
   - drop `funded` there;
   - retire `startWindDown_effect` / `handleStartWindDown_spec` from the WaveHandlers consumers.
   - **Caveat:** first generalize `Scope` (any metas / signers containing the market), or keep a backward spec for
     arbitrary transaction shapes. Otherwise adversarial-shape safety would be lost; today `windDown_refines` covers
     only `[mkt]` / `[]`.
3. **#232 (3):** connect `Outcome` to the trace / `Inv` layer so S09 compositions (drain → resolve → claim) can be
   stated over the contract model. This is what would restore S09 rows. Op 14 alone restores nothing.
4. **#228 / #229 / #230:** unchanged since REVIEW-7666726 §8. `Admitted` is now one shared definition, but it still
   quantifies over the CPI wire state `u`, so it is MID.

## Files

- `proof-ledger/REVIEW-fea4a5d.md` (this file).
- `proof-ledger/make_replacements.py`: new section `7666726..fea4a5d`, which refreshes 33 S09 WEAKER residuals and the
  op14 / op16 / op19 ×2 EQUIVALENT reasons.
- `proof-ledger/replacements.tsv`: regenerated, with pins at fea4a5d.
