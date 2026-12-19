# Proof-ledger review: ef1d4c6 → 362edcb (lean-svm 955345a, unchanged)

One upstream commit: **362edcb** "Migrate InsuranceModule Op 3 CloseReceipt onto Query.Close (#232) and recertify ELF".
The commit message has no body.

- **Files (7, +262 / −29):**
  - `Percolator/InsuranceModule.lean` (+36 / −19): the program change.
  - `Verify/InsuranceContract.lean` (+89) and `Verify/PromiseInsBufDelayedExitFwd.lean` (+90): the new close theorems.
  - `Verify/AbstractInsuranceSpecsModel.lean` (+38 / −1): the `compiled_closeReceipt_auth` proof was redone. Its
    statement did not change.
  - `TypedCertifiedIndex.lean` and `TypedCertifiedInsuranceModule.lean` (2 / 2 each): the ELF re-pin.
  - `PROOFS.md` (5 / 5): line anchors only.
- **lean-svm:** the pin stays at 955345a. Op 3 is the first instance of the `Query.Close` kit that REVIEW-ef1d4c6 §1a
  found had no instances.

```
LEDGER ef1d4c6:  20 same, 0 changed,  0 missing-unreviewed, 197 replaced-ok, 543 replaced-WEAKER
LEDGER 362edcb:  20 same, 0 changed, 15 missing-unreviewed, 192 replaced-ok, 533 replaced-WEAKER   (before review)
LEDGER 362edcb:  20 same, 0 changed,  0 missing-unreviewed, 201 replaced-ok, 539 replaced-WEAKER   (after review)
```

Date: 2026-12-19. This review is read-only:
- `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c` and
  `/home/ubuntu/build-tree/read-lean-svm`, both fetched;
- `llvm-objdump` (platform-tools v1.58) on two ELFs that were **already built locally** (§2);
- reading `svm-antt` `src/sBPF/Ins.antt`;
- the ledger checker.

No Lean was compiled and nothing was built or run in svm-antt.

Abbreviations:
- `IC` = `Percolator/Verify/InsuranceContract.lean`. It declares `namespace PromiseInsBufDelayedExitFwd`.
- `FWD` = `Percolator/Verify/PromiseInsBufDelayedExitFwd.lean`.
- `QC` = lean-svm `LeanSVM/Verify/QueryClose.lean` @ 955345a.
- `IM` = `Percolator/InsuranceModule.lean`.

## Result

**This is a real migration, and it is net positive for Op 3.** CloseReceipt now has a forward, iff-style, tx-level
theorem on the serialized Agave transaction, plus a link to the ELF.

- **Ledger:** 4 CloseReceipt rows that have been WEAKER since ca1d7ab are **restored**.
- **Retired:** nothing. There was no per-handler `validate_*` / forward proof for Op 3 at ef1d4c6 to retire.
- **LOC:** Verify goes **43,286 → 43,502 (+216)**, now 3,502 over the 40K soft cap.
- **Premises:** every premise of the generic `Query.Close.verifySlots` is discharged per instance (`Safe`, `Bounded`,
  `time`, `route`). The remaining premises are:
  - `StrictInput.Prefix 2`: AgaveTxBounds, and the first two keys are distinct;
  - the opcode tag;
  - for the ELF link only, `CheckedArtifact` + `CheckedCursorRuntimeObligations`, the same shape as `cancel_checked`.
- **ELF:** 27,944 B `2e5dab47…` → **28,192 B `3a192ca5…4646`**.
  - The code diff is confined to the Op 3 handler, plus the `zeroWords` helper moving.
  - **The observable behaviour is unchanged:** the same checks in the same order, the same error codes, the same
    tombstone bytes, the same lamport drain and the same event. Two new checks are dead or redundant, and the overflow
    check moved ahead of the writes, which cannot be observed (§2).
  - **The ABI is unchanged.**
- **#235:** Op 3 now carries a proved `Bounded` (`close_bounded`). Op 3 was already size-guarded in source, so this
  proves an obligation; it is not a behaviour fix. The #235 done-check, which is about Withdraw, is still unmet.
- **AnTT:** the certified `closeP` in `Ins.antt` still matches lean's Op 3 on status, error codes, check order and
  accounts. The new Lean order matches AnTT even more literally, with overflow checked before the writes.
- **No new issue.** There are three slop / tool notes (§5).

## 1. Op 3 public theorems, old vs new (Q1)

### 1a. What existed at ef1d4c6

Only one Op 3 theorem existed in percolator-lean at ef1d4c6.

**`AbstractInsuranceSpecs.compiled_closeReceipt_auth`** (`AbstractInsuranceSpecsModel.lean:164`):
- **Kind:** backward and handler-level, for any `input` / `SvmState`.
- **Concludes** from `handleCloseReceipt input s = .ok () s'`:
  - `parseStrict2` ok;
  - the owner slot's signer flag is set;
  - the receipt is owned by `progId`;
  - magic = INSR;
  - the receipt's owner field equals the owner key;
  - `shares = 0`;
  - under 5 no-wrap / disjointness side conditions, `s'` magic = `MAGIC_CLOSED`.
- **Statement unchanged in 362edcb.** Only the proof changed. It grew by 37 lines because the tombstone is now one 8-byte
  store at offset 0, so the proof needs an inline `readU64 → readU32` low-half `testBit` argument.

The 1fe22d9 forward rows (`handleCloseReceipt_exists`, `ins_closeReceipt_dispatch_exists`, with `CloseHyps` /
`ClosePost`) have been gone since ca1d7ab.

### 1b. New in 362edcb (all `PromiseInsBufDelayedExitFwd.*`)

| Theorem | Where | Statement (short) |
|---|---|---|
| `close_bounded` | IC:271 | `closeAction.Bounded`: every `closeQuery` read is within `data_len` (§3) |
| `close_layout` | IC:282 | `closeAction.Safe`: on eval ok, receipt ≠ owner, both writable, receipt owned by pid, and the 17 words fit (136 B) |
| `close_reaped` | IC:311 | if eval ok then `closeContract.commit … receipt = none` |
| `close_ledger` | IC:315 | any `Outcome` of `closeContract` preserves `LedgerFunds` (pid ≠ SPL) |
| `close_enabled` | IC:320 | `Enabled ↔` 1 ≤ ix.size ∧ owner.lam + receipt.lam < 2^64 ∧ receipt ≠ owner ∧ both metas writable ∧ owner ∈ sg ∧ receipt.owner = pid ∧ data.size = 136 ∧ magic = INSR ∧ rec.owner = owner ∧ shares = 0 |
| `close_verified` | FWD:424 | `Verified closeContract … (InsuranceModule.dispatch ACC_MEM_LO)` within the dirty footprint (receipt data + both lamport words), with post `Query.Close.Written` (memory = writeWords closeWrites, owner lamports = sum, receipt lamports = 0) |
| `close_refines` | FWD:450 | **all outcomes** (short ix, overflow, every guard): `Outcome closeContract … (succeeded (dispatch …)) (executeChainTxn c pid dispatch cm sg ix).accts`. That is, success ↔ Enabled, and accounts = commit on success, else unchanged |
| `close_step_reaped` | FWD:458 | if eval ok then the committed chain has `receipt = none` |
| `close_step_ledger` | FWD:473 | `LedgerFunds c → LedgerFunds (executeChainTxn …)` |
| `close_checked` | FWD:483 | the pinned ELF (`CheckedArtifact expectedElfSize expectedSha256Hex`) realises `closeContract`, and the machine retCode/accounts agree with `close_refines` |

`closeContract = closeAction.model … 0 = .seq (.words receipt closeWrites) (.transfer receipt owner receipt.lamports)`.
The common premises are `S : StrictInput.Prefix 2 c (cancelMetas receipt owner q) sg ix pid` and
`tag : ix[0] = 3`.

### 1c. Equal-or-stronger at compiled level?

**Safety (backward).** `compiled_closeReceipt_auth` is unchanged. Tx level, `close_refines` + `close_enabled` now also
give the exact guard set on success: signer, owner binding, `shares = 0`, size, magic and owner = pid. **Equal or
stronger.**

**Forward existence.** Under `Prefix 2` + tag, dispatch succeeds **iff** the `close_enabled` conditions hold.
Compared with 1fe22d9 `CloseHyps`:
- **Dropped:** the `pend0` premise (`pendingWithdrawShares = 0`), which the handler never checks, so the new theorem
  covers more receipts.
- **Discharged by the serialized entry:** all 11 raw-memory layout / no-wrap / disjointness premises.
- **New:** the failure side (accounts unchanged).

**Stronger.**

**Rent reclaim, rule (c).** The owner gets exactly `owner + receipt` lamports, and the receipt is reaped.
- **Reaping:** stated by `close_step_reaped`.
- **The owner's credit is derivable, not stated.** It follows from `close_refines`'s `accounts = commit` and
  `Contract.apply (.transfer …)` (lean-svm `HandlerContract.lean:53`, `commit` :177). It also appears memory-level in
  `close_verified`'s `Written`.
- **No named lemma.** Nothing like `close_step_owner_credit` exists. Old `ClosePost` stated it explicitly. That is a
  presentation gap only, not a lost guarantee.
- **Rule (c) holds at compiled level for any non-aliased shape.** That means any writable flags, any signer list and
  any trailing accounts (`QueueShape`).

**Tombstone.**
- `Written` gives receipt data = `closeWrites` (16 zero words + word 0 = `0x44454144`), the same bytes as 1fe22d9
  `ClosePost` (magic = DEAD, bytes 4..136 zero).
- After commit, the receipt is `none` (0 lamports), so the tombstone only matters within the transaction.

### 1d. Premises (`Query.Close.verifySlots`, QC:161): discharged or assumed

| Premise | Status |
|---|---|
| `u.Safe` | **discharged**: `close_layout` |
| `u.Bounded` | **discharged**: `close_bounded` |
| `time` | **discharged**: the handler passes `AccountView.lamports receipt` as the "clock" (IM:796). `close_verified` proves it with `fwd_lamports`. The resulting "slot" is the receipt's lamports. `compute` / `fields` ignore it, but **`event` uses it**: `closeAction.event := fun _ lam _ => ⟨EVT_INS_CLOSE, lam, 0, 0, 0⟩`, so this is how the receipt's lamports reach the log. The `Contract` model has no events, so instantiating it at slot 0 is sound. This is a naming oddity, not a gap (§5a) |
| `route` | **discharged**: `dispatch_eq_of_opcode` + `parsePair` |
| `LocalTxSetup` / `nonDup` | replaced by **`Prefix 2`**: only the first two keys are distinct, and trailing copies are allowed (dup markers). **An aliased receipt = owner pair is not covered by any Op 3 theorem.** The handler rejects it (109), and there is no `alias_*` analogue for close, unlike Ops 4/5. This is #232 "Next" 2 |
| ELF | `close_checked` assumes `CheckedArtifact` + `CheckedCursorRuntimeObligations`. This is the same shape as `cancel_checked` (FWD:175), minus `room` / `align`, because Close makes no clock syscall and so needs no stack buffer (the ELF still spills to `[r10-0x8]` / `[r10-0x10]`) |

**Consumers.** The `close_*` theorems have **no consumer**: `git grep` finds callers only among themselves. Op 3 is not
a step of `CombinedInsStep` / `ExitStep` / any `LedgerTrace` constructor. So `close_step_ledger` is a one-step lemma
that no trace uses yet (#232 ask 4).

### 1e. Retired / LOC

- **Retired:** nothing.
  - At ef1d4c6, Op 3 had no `validate_*` or forward proof (the 1fe22d9 ones were deleted in ca1d7ab), so nothing could
    be retired.
  - The old `svm_symexec` proof of `compiled_closeReceipt_auth` is kept and grew by 37 lines.
- **Verify:** 101 files, **43,286 → 43,502 (+216)**. By file: IC +89, FWD +90, `AbstractInsuranceSpecsModel` +37, ELF
  pins ±0.
- **Program:** `InsuranceModule.lean` +17 (36 / −19). The handler body is now 5 lines, plus the 35-line
  `closeQuery` / `closeWrites` / `closeAction`.

## 2. ELF (Q2)

| | Size | sha256 | Source |
|---|---|---|---|
| ef1d4c6 | 27,944 B | `2e5dab4759f2358113e4dbe277ad58fc48fb53a8768af8d14371ad714ccec40b` | existing local build (`agent-a530b23c…/antt-elf/insurance_module.so`, the devnet AnTT swap baseline) |
| 362edcb | **28,192 B** | **`3a192ca52770cf4126815588b67fb15252820f3eb986fcefbc8244477ffd4646`** | existing local build `build-tree/bc2a0c6/src/build/` (HEAD 362edcb, `git status` clean); equals the new pin (`TypedCertifiedInsuranceModule:13-14`, `TypedCertifiedIndex:69/84`) |

I did not build either ELF myself. Both hashes equal the pins.

`.text` grows 0x6bd8 → 0x6cd0 (+248 B, 31 insns). The comparison was `llvm-objdump -d`, normalised for branch/call
offsets and trailing negative immediates.

**Outside Op 3, the two binaries are identical up to those offsets.** The only other change is that the `zeroWords`
helper (still used by other ops) moved.

**Op 3 handler, old (0x17f0…) vs new (0x17a8…):**

| Step | ef1d4c6 | 362edcb | Observable? |
|---|---|---|---|
| nacc < 2 | `0xb00000000` (NotEnoughAccountKeys) | same | no |
| dup markers slot 0/1 (`!= 0xff`) | `0x6d` (109 aliasedAccounts) | same | no |
| `ix.len < 1` | (none) | **new** → `0x300000000` | **no**: `dispatch` already requires `ix.len >= 1` (IM:896) |
| receipt key == owner key (32-B compare) | (none) | **new** → `0x6d` | **no**: after the dup-marker check, distinct slots carry distinct keys under Agave serialization |
| writable receipt / owner | `0x400000000` ×2 | same, same order | no |
| owner signer | `0x800000000` | same | no |
| receipt owner == program | `0x1200000000` (IllegalOwner) | same | no |
| data_len == 136 | `0x400000000` | same | no |
| magic u32 == `0x52534e49` "INSR" | `0x64` (100) | same | no |
| data[48..80] == owner key | `0x6f` (111) | same | no |
| shares (data+8) == 0 | `0x1fd` (509) | same | no |
| **lamport overflow** | checked **after** zeroing + stamp | checked **before** any write | **no**: an error aborts the tx, so the result is the same 24 (`0x1800000000`) with no writes committed |
| data zeroing | `call zeroWords(data, 0, 17)` loop, then `stw [data+0], 0x44454144` (4 B) | 16 × `stdw 0` at data+8..+128, then `stdw [data+0], 0x44454144` (8 B, upper half 0) | **no**: the final 136 bytes are identical (`DEAD` + 132 zero bytes) |
| lamport drain | `owner += receipt; receipt = 0` | same | no |
| event | `log64(54, receipt_lam, 0, 0, 0)` | same | no |

The "clock" load of `receipt.lamports` is shared with the drain: one `ldxdw [r6+0x50]` feeds both the sum and the event's first argument.

**Conclusion.**
- **ABI and behaviour:** the same accounts (2), ix `[3]`, error codes, first-failing-check order and success effects.
- **Size:** +248 B, from the unrolled stores and the two extra checks.
- **CU:** slightly lower on success, because the zeroing loop is unrolled. This was not measured.
- **Deployment:** the r16 mainnet insurance binary is still 85709e4's 28,056 B `6602dad3…`, which is neither of these.

**#235 for Op 3.**
- **Old binary:** it already checked `data_len == 136` before the first data load, so it never read past `data_len`.
- **New proof:** `close_bounded` now proves it for every input. `Fits` is `off + width ≤ data.size`, discharged
  from the size check. The writes are covered by `Safe`'s `Fits` (136 ≤ data.size).
- **Not a memory-model fix:** `rawLoadU64` / `slotByte` are unchanged (lean-svm pin unchanged).
- **Done-check still unmet:** the #235 done-check (an unguarded **Withdraw** fails to verify) does not apply here,
  because Op 2 is still SolanaM.

## 3. AnTT certified CloseReceipt (read-only)

Read `build-tree/svm-antt` @ b1e0a99, `src/sBPF/Ins.antt:110-133` (`closeL` / `closeP`). At each clone's HEAD, the file is
identical in `svm-antt-sbf` (both last touched in 228b3e7); the swap's f9b6e11 was not diffed separately. Nothing there was built or run.

The AnTT header says "ABI-identical … @ dae6a4c". Lean Op 3 was unchanged from dae6a4c to ef1d4c6, so the question is
whether 362edcb diverges.

| AnTT `closeL` | lean 362edcb | Match |
|---|---|---|
| `req (2 ≤ nacc) E_KEYS` | `parseStrict2`: nacc < 2 → `0xb00000000` | yes |
| `req (kKey 1 ≠ kKey 0) E_ALIAS` (109) | dup markers → 109, then key compare → 109 | yes (same code, first-failing) |
| writable 0, writable 1 → `E_ACCDATA`; signer 1 → `E_SIG`; owner 0 = prog → `E_OWNER` (18); dlen 0 = 136 → `E_ACCDATA`; magic → 100; field 48 = key 1 → 111; shares (8) = 0 → 509 | same order, same codes | yes |
| `req noCarry(lam1, lam0) E_OVERFLOW` **before** writes | overflow **before** writes (new) | yes. ef1d4c6 checked it after the writes, which was equivalent but not literal |
| `loop 17 (wfld 8 … 0)` + `wfld 0 4 0 MAGIC_CLOSED` | 16 zero words + 8-B `0x44454144` at 0 | same 136 bytes |
| `wlam 1 (lam1+lam0)`, `wlam 0 0`, `log5 54 lam0 0 0 0` | same | yes |
| entry `req (1 ≤ ixlen) E_IXDATA` | dispatch `ix.len ≥ 1` → `0x300000000` (+ dead handler copy) | yes |

**Lean 362edcb still matches the AnTT spec** for status, error, accounts and effects.

The devnet AnTT pairing (c38ec01 / 106d1fc, 0 mismatches) was run against the **old** lean ELF `2e5dab47…`. Re-pairing
with `3a192ca5…` is optional; by the diff above it should again give 0 mismatches.

## 4. Ledger and LOC (Q3)

**Checker before the review:**

```
LEAN_REPO=/home/ubuntu/build-tree/read-bec5e1c scripts/proof-ledger-check.sh origin/main   (origin/main = 362edcb)
LEDGER 362edcb: 20 same, 0 changed, 15 missing-unreviewed, 192 replaced-ok, 533 replaced-WEAKER
```

**The 15 stale rows** are a pinning artefact only. They break down as:
- 10 Withdraw / payment rows, with replacements `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger`;
- `TypedCertifiedInsuranceModule.entry_ok_iff`, with replacement `certified_insuranceModule_withdraw_sound`;
- 4 request / cancel rows: `handleRequestWithdrawK_exists`, `ins_requestWithdraw_dispatch_exists`,
  `ins_cancel_dispatch_exists`, `ins_cancel_request_exists`.

For every pinned replacement, the statement text and section ctx are identical (ef1d4c6 → 362edcb). `explain_tdeps`
lists only:
- the `handleCloseReceipt` body, reached through `InsuranceModule.dispatch`;
- `ClosePos` (new);
- `EVT_INS_CLOSE` / `MAGIC_CLOSED` (GONE: tool gap, §5);
- for the ELF row, `expectedElfSize` / `expectedSha256Hex`.

None of these rows is about Op 3, and the ELF diff (§2) shows no change outside Op 3. **All 15 are re-pinned with
their verdicts kept.**

**Restored (WEAKER since ca1d7ab → ok), 4 rows:**

| Row (1fe22d9) | New pin | Verdict |
|---|---|---|
| `TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists` | `close_refines`, `close_enabled`, `close_step_reaped`, `close_verified` | **STRONGER**: iff, failure side, `pend0` dropped, layout discharged |
| `TypedInsRequestCloseExists.handleCloseReceipt_exists` | `close_verified`, `close_refines`, `close_enabled` | **SUBSUMED-HELPER**: handler row; `close_verified` routes dispatch → handler at every sp (precedent `handleRequestWithdrawK_exists`) |
| `TypedWithdrawQueueNiAgave.insClose_requires_owner_signer` | `compiled_closeReceipt_auth`, `close_refines`, `close_enabled` | **EQUIVALENT** (precedent `pvCancel_requires_owner_signer`, 8e8e9c3: its 1fe22d9 row also concluded `pOwner ∈ sg` on a serialized tx and was restored onto a handler-level signer-flag theorem). This is the one judgement call. Residual: the old statement took any metas; the tx-level form needs `Prefix 2`. Aliased receipt = owner was vacuous in the old statement (run fails with 109), but the glue "serializeTx + parseStrict2 ok → Prefix 2" is not stated |
| `TypedModuleMathAndIns.insModule_close_requires_empty_receipt` | `compiled_closeReceipt_auth`, `close_enabled` | **STRONGER**: a ledger catch-up. The replacement predates 362edcb (only re-proved here) and concludes a superset: + owned by program, + magic, + DEAD stamp |

**Checker after the review:** **20 same, 0 changed, 0 missing-unreviewed, 201 ok, 539 WEAKER**. The selftest passes.

**Files:**
- `make_replacements.py`: new section "ef1d4c6..362edcb".
- `replacements.tsv`: regenerated at 362edcb. The reviewed_at column and the header are re-stamped for all rows, as on
  every regeneration.
- `ledger.tsv`: unchanged.

**LOC:** Verify is 43,502 (+216). There is no implementation-side proof deletion.

## 5. Slop / weakening / trust (Q4)

**Build status is upstream's claim.** No Lean was compiled here, so "the new proofs build" rests on upstream CI (as in
REVIEW-ef1d4c6). The added lines contain no `sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` /
`extern` / `unsafe` / `opaque`.

**No weakening.** Every Op 3 statement is equal or stronger, and no other statement changed.

### 5a. The "clock" is the receipt's lamports (slop)

`Query.Close.run` requires a `clock : SolanaM UInt64`. Op 3 needs no clock, so the handler passes
`AccountView.lamports receipt` (IM:796).

**The value is used, not ignored.** `compute` and `fields` ignore the slot, but `closeAction.event` logs it:
`⟨EVT_INS_CLOSE, lam, 0, 0, 0⟩` (IM:785), and `run` calls `u.event a slot b`. So the "clock" is how the receipt's
lamports reach the log.
- **Do not replace it with `pure 0`.** That would make Op 3 log 0, an observable change that also breaks the AnTT
  `log5 54 lam0` match.
- **Better fix:** give `Close.event` the target's lamports, which `run` already loads for the drain, so no clock is
  needed.
- **Why it is harmless today:** the `Contract` model has no events, so instantiating it at slot 0 is sound. It also
  means the event's payload is unverified by any theorem, as for every op.

In the ELF, the load is shared with the drain (one `ldxdw [r6+0x50]`).

### 5b. Inline bit lemma (slop, LOC)

`compiled_closeReceipt_auth` gains a 25-line `Nat.testBit` proof that `(readU64 p).toUInt32 = readU32 p`. That belongs
in lean-svm (`SvmState.readU32_of_readU64_low`, or similar) and would be reusable by every 8-byte-tombstone / 4-byte-tag
read. Keep the theorem itself: it is the only Op 3 statement without a `Prefix 2` premise (any input), and two of
the restored rows (§4) rest on it.

### 5c. Rule (c) credit not named

Owner credit = receipt lamports is derivable from `close_refines`, but no lemma states it, and PROOFS.md does not
mention any of the new `close_*` theorems. The PROOFS.md diff is anchor-only.

Separately, PROOFS.md:1572 (`[RequestWithdraw](Percolator/InsuranceModule.lean#L796)`) is now stale: line 796 is the end
of `handleCloseReceipt`, and the RequestWithdraw `quote` moved +17 lines.

### 5d. Aliased receipt = owner

There is no Op 3 alias theorem (Ops 4/5 have `alias_*`). The handler rejects the case (109), so there is no money
effect. This is #232 "Next" 2.

### 5e. Ledger tool gap (ours, not upstream)

`proof_ledger.py`'s dependency walker does not follow dotted method references to local defs (`closeAction.run`,
`cancelAction.runEntry`). So `closeAction` / `closeQuery` / `closeWrites` are **not** in any row's `tdeps_fp`.
- **Consequence:** an Op 3 body change confined to those defs would not flag rows.
- **Not new:** this predates 362edcb; `cancelAction` was already missed through `handleCancelWithdraw` at ef1d4c6.
- **Mitigation is partial.** The ELF hash is in the closure of `entry_ok_iff`'s replacement only. The four restored
  rows are guarded only by the guard lists in the `close_enabled` and `compiled_closeReceipt_auth` statements, so a
  change to `closeWrites` or the drain `dest` would not flag them. Pinning `close_checked` would cover that, but the
  Op 4/5 rows don't pin their `*_checked` theorems either, so I kept the same shape.
- **Fix:** worth fixing in `scripts/proof_ledger.py`. Not done here (out of scope).

### Distinct new findings

**None to file as a new issue.** §5a-5d are proof-presentation items with no user-flow money gap (memory: user-action
gaps only). They go in the #232 comment below.

## 6. Suggested comments (for the user to post, if they choose)

### #232

> 362edcb migrates InsuranceModule Op 3 (CloseReceipt) onto `Query.Close`. This is P4 Half 1 clause 3, and the first
> `Query.Close` instance.
> - **Premises discharged per instance:** `Safe` = `close_layout`, `Bounded` = `close_bounded`, `route` =
>   `dispatch_eq_of_opcode`, and `time` via a lamports read.
> - **New theorems:** `close_refines` gives every outcome of dispatch on the serialized Agave tx under `Prefix 2`.
>   `close_enabled` is the iff. Also `close_step_reaped`, `close_step_ledger`, and `close_checked` (ELF).
> - **Ledger:** 4 CloseReceipt rows that had been WEAKER since ca1d7ab are restored: dispatch/handler existence,
>   owner-signer and empty-receipt.
> - **ELF:** 28,192 B `3a192ca5…4646`. The diff is confined to Op 3, with the same check order, codes, tombstone bytes,
>   drain and event. ABI unchanged.
> - **Cost:** Verify +216 (43,502), and no `validate_*` was retired (Op 3 had none).
>
> Small follow-ups:
> 1. **Name the rent-reclaim promise.** Add a lemma stating owner lamports' = owner + receipt on success. Today it is
>    only derivable from `Outcome` / `commit`, and PROOFS.md does not mention the new `close_*` theorems.
> 2. **The receipt's lamports are passed as `clock`** (`InsuranceModule.lean:796`), and `closeAction.event` logs that
>    value. A `Close.event` that receives the target's lamports (already loaded by `run` for the drain) would remove
>    the fake clock. `pure 0` would not do: it would change the logged value.
> 3. **Move the bit lemma.** The 25-line `readU64 → readU32` low-half `testBit` proof in `compiled_closeReceipt_auth`
>    belongs in lean-svm as a lemma.
> 4. **No alias theorem for close.** Ops 4/5 have `alias_*`; receipt = owner is rejected by the handler but not proved
>    ("Next" 2).
> 5. **No consumer.** Op 3 is not a step in any `ExitStep` / `LedgerTrace`, so `close_step_ledger` is unused (ask 4).
> 6. **Stale anchor.** PROOFS.md:1572's `InsuranceModule.lean#L796` (RequestWithdraw) now points into
>    `handleCloseReceipt` (+17 shift).
>
> Next per P4 Half 1: Withdraw (Op 2) onto `CpiUpdate2`. REVIEW-ef1d4c6's caveats still apply there: `after_ok` /
> `after_req` must come from pre-state facts, and `splTransfer` is not linked to `splTokenTransferV1`.
>
> (Review: percolator-cli proof-ledger/REVIEW-362edcb.md.)

### #235

> 362edcb: Op 3 CloseReceipt is now on the bounded `Query` path. `close_bounded` proves `closeAction.Bounded`, so every
> read is within `data_len`, and the writes fit via `Safe`.
> - **Not a fault fix:** Op 3's source already checked `data_len == 136` before its first data read, so this proves an
>   existing guard.
> - **Memory model unchanged:** `rawLoadU64` / `slotByte` still return a value past `data_len`.
> - **Done-check unmet:** Withdraw (Op 2) is still SolanaM. Vault Op 9 / 3 / 4, Reward SubmitBid and Core CloseAccount
>   are unchanged.

### #231 / #228 / #226

No comment suggested. Nothing in their checklists moved.

## 7. Verdict

1. **Q1. Op 3 is migrated, and its statements are stronger.**
   - `close_refines` / `close_enabled` / `close_verified` / `close_checked` give tx-level forward + failure behaviour
     and link to the ELF.
   - `compiled_closeReceipt_auth` is unchanged.
   - All `Query.Close` premises are discharged. `Prefix 2` and the ELF runtime obligations remain.
   - Rule (c) holds at compiled level, but is derivable, not named.
   - Nothing was retired, and Verify is +216.
2. **Q2. The ELF is 28,192 B `3a192ca5…`**, matching an existing local build of 362edcb.
   - The behaviour and ABI of the Op 3 close path are unchanged: the same codes and order, `0x44454144` + zeros, the
     drain and the event.
   - There is one dead check, one redundant check, and overflow moved before the writes (not observable).
   - #235: `Bounded` is proved for Op 3, which was already guarded. The Withdraw done-check is still open.
3. **Q3. Ledger: 15 rows re-pinned (pinning artefact) and 4 CloseReceipt rows restored**, giving 201 ok / 539 WEAKER.
4. **Q4. No weakening and no new issue.** The slop notes are in the #232 comment, and the ledger dependency-walker gap
   (§5e) is ours.
5. **AnTT `Ins.antt` closeP still matches lean 362edcb** on status, errors, accounts and effects.

## Files

- `proof-ledger/REVIEW-362edcb.md` (this file).
- `proof-ledger/make_replacements.py` (section "ef1d4c6..362edcb").
- `proof-ledger/replacements.tsv` (regenerated at 362edcb).
