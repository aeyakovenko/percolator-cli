# Proof-ledger review: 11dbdaf → 677ca71 (lean-svm 955345a, unchanged)

One upstream commit: **677ca71** "Migrate InsuranceModule Op 2 Withdraw onto Query.CpiUpdate2 (#232, #234, #235) and
recertify ELF". The commit message has no body.

- **Files (12, +1,925 / −425):**
  - `Percolator/InsuranceModule.lean` (+330 / −89): the program change.
  - `Verify/AbstractInsuranceSpecs.lean` (+708 / −112): a new `Kit` that peels the new handler (`withdrawKPeel`,
    `withdrawQueryRun_ok`, `withdrawComputeEval_ok`, `WithdrawReadFacts` / `WithdrawPlanFacts`), and the backward
    proofs re-done on it.
  - `Verify/InsuranceContract.lean` (+331): `withdraw_bounded` / `withdraw_layout`, plus the #235 negative witness.
  - `Verify/PromiseInsBufDelayedExitFwd.lean` (+172): the zero-payout forward theorems.
  - `Verify/PromiseInsBufWithdrawFwd.lean` (+204 / −69): the paying path ported, and `Entry.distinct` added.
  - `Verify/PromiseCompBackwardSafety.lean` (+59 / −53): `handleWithdrawK_minPayout_enforced` restated.
  - `Verify/PromiseInsuranceTxSpecs.lean` (+38 / −34): proofs only.
  - The ELF re-pin (2 × ±2), plus PROOFS / INVARIANTS / README.
- **lean-svm:** the pin stays at 955345a. Op 2 is the first instance of `Query.CpiUpdate2`, but only its local half
  (`verify_local` / `ledger_local`) is instantiated (§1c).

```
LEDGER 11dbdaf:  20 same, 0 changed,  0 missing-unreviewed, 201 replaced-ok, 539 replaced-WEAKER   (clean)
LEDGER 677ca71:  20 same, 11 changed, 28 missing-unreviewed, 172 replaced-ok, 529 replaced-WEAKER (before review)
LEDGER 677ca71:  20 same, 0 changed,  0 missing-unreviewed, 201 replaced-ok, 539 replaced-WEAKER  (after review)
```

Date: 2026-12-19. This review is read-only:
- `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c` and
  `/home/ubuntu/build-tree/read-lean-svm`, both fetched;
- `llvm-objdump` (platform-tools v1.58) on two ELFs that were **already built locally** (§2);
- reading `svm-antt` `src/sBPF/InsFull.antt`;
- the ledger checker and its selftest.

No Lean was compiled, and nothing was built or run in svm-antt.

Abbreviations:
- `IC` = `Percolator/Verify/InsuranceContract.lean`, which declares `namespace PromiseInsBufDelayedExitFwd`.
- `DFWD` = `Percolator/Verify/PromiseInsBufDelayedExitFwd.lean`.
- `WFWD` = `Percolator/Verify/PromiseInsBufWithdrawFwd.lean`.
- `AIS` = `Percolator/Verify/AbstractInsuranceSpecs.lean`.
- `IM` = `Percolator/InsuranceModule.lean`.
- `QCU` = lean-svm `LeanSVM/Verify/QueryCpiUpdate.lean` @ 955345a.

## Result

**This is a half migration.**
- **Zero-payout path:** fully on the kit, with tx-level forward theorems. The #234 burn on a reaped market is proved
  forward (`withdraw_zero_refines` + `withdraw_reaped_zero`), and `Bounded` is proved, with a negative witness for an
  unguarded read.
- **Paying path:** not on the kit. `CpiUpdate2.verify_cpi` has no instance. The positive-payout results are the
  e0db2ac raw proofs re-ported onto the new body.

| Question | Answer |
|---|---|
| Ledger | **0 restored, 0 weakened.** All 39 moved rows are review-stale through `handleWithdrawK`. Statement text and ctx are unchanged except one restated backward theorem (kept STRONGER) and one new pre-state premise (`Entry.distinct`) on the ledger-derived pair (rows already WEAKER) |
| `after_ok` / `after_req` (our #232 caveat 1) | **Neither discharged nor left as a premise**: `verify_cpi` is not used at all. `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger` keep their e0db2ac pre-state premises, plus `Entry.distinct` |
| `splTransfer` ↔ `splTokenTransferV1` (caveat 2) | Not linked. The pin is unchanged, and `git grep splTransfer 677ca71 -- Percolator` finds no use |
| #238 / `navFit` | Untouched. The checked adds in `depositNav` / `navQuote` / `requestNav` and `RequestReady.navFit` are unchanged. Withdraw itself has no NAV add |
| #235 | Withdraw's `u.read` is now proved `Bounded`, including the guarded market reads, and an unguarded variant is proved **not** `Bounded`. That meets the done-check's Withdraw clause **only on the bounded-path reading**, and only for theorems built on the kit. The memory model is unchanged, the paying and backward theorems don't consume `Bounded`, `withdrawAfter` reads pool data outside it, and Vault / Reward / Core are unchanged. **Not closable as written** (§3) |
| ELF | **28,808 B `4064730e…aacb`**, equal to a local build of 677ca71. The diff is confined to the Op 2 handler plus two removed noinline helpers. Success behaviour, CPI and event are unchanged, and the ABI is unchanged. Error precedence changed on one double-fault class (§2) |
| AnTT | `InsFull.antt` `withdrawL` still matches lean on status, accounts and effects. **The first error code now differs** when `ix.len < 9` and an account repeats: lean returns 109, AnTT `E_IXDATA` (§2c) |
| LOC | Verify **43,802 → 45,046 (+1,244)**, now 5,046 over the 40K soft cap. The program grows by +241 |

## 1. Op 2 public theorems, old vs new (Q1)

### 1a. The program change

`handleWithdrawK` (IM:963-996) keeps `parseIxOnly`, `n >= 10`, the 9 cursors and 10 `requireNonDup`, then calls
`(withdrawAction kind).run getClockSlot ⟨slot, ix, progId⟩`.

`withdrawAction : CpiUpdate2 WithdrawPos 9 WithdrawRead WithdrawPlan` (IM:946-961) has these parts:
- **`read = withdrawQuery`** (IM:867-917): every account check and field read, including the market. The market read
  is `branch (owner == core && size >= MktOff.size) (branch (magic == MARKET && id == pool.id) (word mkt cashOff) 0) 0`,
  so the magic, id and cash loads sit inside the size branch. It also reads the 4 writable flags and the token-program
  key as Bools.
- **`compute = withdrawCompute`**: cooldown, then cap, then `mulDiv` live, then `mkWithdrawPlan`, then gates (minPayout,
  and if `payout > 0` the 4 writable flags and the token program). Each piece is a hand-written Run / Eval / valid triple.
- **`fields₁`:** pool `totalShares`.
- **`fields₂`:** the receipt's `shares`, `minShares`, `pending`, `reqSlot`, `unlock` and `exitCap`, all six stored
  unconditionally. When `delay = 0` they keep their old values.
- **`after = withdrawAfter`:** if `payout > 0`, the 7-account CPI (`cpiWithdrawInsurance`); then `log64 53`.

`CpiUpdate2.run` (QCU:21) puts `ix.len >= 9` first, then `read`, `clock`, `compute`, the stores and `after`. So the old
`n >= 10 && ix.len >= 9` require is split, and `ix.len >= 9` now runs **after** the 10 dup-marker checks.

### 1b. New theorems

| Theorem | Where | Statement (short) |
|---|---|---|
| `withdraw_bounded` | IC:406 | `(withdrawAction k).Bounded`: every `u.read` access is within `data_len` for any `Inputs` with `9 ≤ ix.size`, including the market reads (the `poolCashOff` bound is ≤ `MktOff.size`) |
| `withdraw_layout` | IC:411 | `.Safe`: on eval ok, pool ≠ receipt, both writable, both owned by pid, and the writes fit (pool ≥ `InsPoolOff.size`, receipt = 136) |
| `unguardedWithdraw_reaped_not_bounded` | IC:499 | Take the same query with the size branch removed (`unguardedWithdrawAction`). On a 0-byte market with all prior checks passing, it is **not** `Bounded`, while `withdrawAction.read.bounded x` holds |
| `unguardedWithdraw_not_bounded` | IC:570 | the same, unconditional, via a concrete witness input (168-B pool, 136-B receipt, burn 1) |
| `withdraw_route` | DFWD:587 | under `Prefix 10` + tag 2, `dispatch = (withdrawAction kind).run getClockSlot (slotCursor …)` at any sp |
| `withdraw_reaped_zero` | DFWD:619 | `c.accts mkt = none` → every successful `eval` has `payout = 0`, for queued and instant pools |
| `withdraw_zero_verified` | DFWD:670 | `Validates withdrawLocalContract` of dispatch (via `verify_local`), given `room 41`, `align` and `zero : ∀ eval ok, payout = 0` |
| `withdraw_zero_refines` | DFWD:687 | **all outcomes** under `zero`: `Outcome withdrawLocalContract … (succeeded dispatch) (executeChainTxn …).accts` |
| `withdraw_zero_ledger` | DFWD:696 | `LedgerFunds` preserved under `zero` (pid ≠ SPL) |

The common premises are `S : StrictInput.Prefix 10 c (withdrawMetas … w) sg ix pid` and `tag : ix[0] = 2`.

### 1c. Is `after_ok` / `after_req` discharged from pre-state? (our #232 caveat 1)

**Neither discharged nor assumed. `CpiUpdate2.verify_cpi`, `ledger_cpi` and `protects_cpi` have zero uses**
(`git grep` over `Percolator/`). Only `verify_local` and `ledger_local` are instantiated, and only for the
`payout = 0` branch.

The paying branch is still proved the e0db2ac way:
- `paying_withdraw_reaches_core` (WFWD:328) now `dsimp`s `withdrawAction` / `CpiUpdate2.run`.
- It replays the query by hand (`hQuery`, ~100 lines), and replays compute through `withdrawComputeEval`.
- It reaches the same `stage_forward` Core call site as before.

`linked_withdraw_of_ledger` (WFWD:1352) and `delayed_settlement_of_ledger` keep their statement text. Their premises
are still `Ready` (∋ `Entry`) / tag / `nd` + `LedgerFunds` / `CallKeys` / `CoreLedger` / `Registered`, with
`DebitInputs` derived. So the caveat's failure mode, a migration that turns `after_ok` into a premise, **did not
happen**. But the kit's CPI composition is also not exercised, so there is no `Contract`-level paying theorem.

**One new pre-state premise.** `Entry` (WFWD:122, field at :128) gains:

```lean
distinct : readPubkey s (keyPtr (a 0)) ≠ readPubkey s (keyPtr (a 1))
```

It is used to pass the new `check (!same pool receipt) 109` in `withdrawQuery`. It flows through `Ready` into both
ledger-derived theorems and is **assumed**.
- **Derivable only in the serialized context, and not derived there.** Lean-svm
  `CommitLift.txAccSpecs_nonDup_key_ne` gives `metas[i].key ≠ metas[j].key` for non-dup slots of
  `txAccSpecs c metas signers`.
  - **Where it applies:** inside `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger`. There
    `specs = b.specs = txAccSpecs …`, `start` is the serialized state, and `AccountImage.of_input` links
    `accKey start (slotPtr j)` to `b.key j`, so `distinct` is a ~3-line consequence of `Entry.nd 0/1`.
  - **Where it doesn't:** it is not derivable from `Entry.nd + valid` over arbitrary `specs` / `s` (the `Entry` level).
  - **Status:** upstream assumes it at both levels.
- **No money gap:** it holds on every real serialized tx whose slots 0/1 carry no dup marker.
- **Ledger effect:** the 10 rows on this pair are already WEAKER, so their verdict is kept, with the note.

### 1d. The #228 / ledger-derived results: equal or stronger?

- **`linked_withdraw_of_ledger` / `delayed_settlement_of_ledger`:** the statement text is the same, plus one derivable
  premise (`Entry.distinct`). That is **equal modulo that premise**, so strictly weaker by one assumed pre-state fact.
- **`Settlement.of_inputs`, `paying_withdraw`, `linked_withdraw`:** the statement text is unchanged (proofs only).
- **#228 gaps from the REVIEW-e0db2ac comment:**

  | Gap | Status after 677ca71 |
  |---|---|
  | 1. instant pools (delay 0) with payout > 0 | **open**: `Entry.queued : delay > 0` still blocks |
  | 2. zero payout, including the #234 reaped market | **closed forward at tx level** for `payout = 0`: `withdraw_zero_refines` (Prefix 10 + `zero`) + `withdraw_reaped_zero` (discharges `zero` when `c.accts mkt = none`). The composition is a one-liner but isn't stated. There is no `withdraw_zero_checked` ELF link (Op 3 has `close_checked`) |
  | 3. vault debit / share burns not packaged | open |
  | 4. certified rows not ELF-lifted; entrypoint rows conclude `dispatch` | open |
  | 5. delayed path assumes facts on `next` | open |
  | 6. `CoreLedger` solvency fields assumed | open |

- **Overclaim:** PROOFS.md says `withdraw_zero_*` covers "instant pools". It does only when `payout = 0`. On a live
  instant pool `payout = floor(burn·I/S)`, so positive-payout instant withdrawals have no forward theorem (gap 1).

### 1e. Backward theorems

- **Unchanged statements:** all `compiled_withdraw_*`, `compiled_requestWithdraw_*`, `tx_*`,
  `withdraw_exact_payout_nonzero`, `insuranceModule_withdrawK_payout_requires_live_matching_marketId`,
  `combinedInsTrace_refines_insPoolTrace` and `certified_insuranceModule_withdraw_sound`. Their statement text and
  section ctx are identical, and the `withdrawGate%` / `commitExitPost%` macros are untouched. Only the proofs moved
  onto `Kit.withdrawKPeel`.
- **`handleWithdrawK_minPayout_enforced`** (`PromiseCompBackwardSafety.lean:28`) **was restated.** It is still
  backward, for any input, with only the `run` premise:
  - **Now:** one clock read; explicit cooldown arithmetic; `capLimit = u64::MAX` when delay = 0, else the pending /
    unlock / `floor(burn·exitCap/pending)` facts; `live = floor(burn·cash/shares)` with `cash` read at the **entry**
    state behind the owner + size guard; `plan.payout = min live cap`; `minPayout ≤ payout`. The CPI + event tail runs
    from `withdrawMidState`.
  - **Dropped from the tail text:** the writable ×4 / token gates and the explicit store sequence. Both now live
    inside `withdrawCompute` / `withdrawMidState`, and neither is the row's subject.
  - **Verdict:** STRONGER, kept (the old form read `cash` at an intermediate state `b`).

### 1f. Retired / LOC

- **Retired:** the old raw SolanaM withdraw lemmas (`withdrawCooldown`, `exitCapOfRun`, `marketCash_run`, …;
  AIS −112) and the `exitCapLimit` / `commitExitQueue` program helpers.
- **Verify:** 101 files, **43,802 → 45,046 (+1,244)**. By file: AIS +596, IC +331, WFWD +135, DFWD +172, CompBackward
  +6, TxSpecs +4.
- **Program:** IM +241. That is ~200 lines of Run / Eval / valid triples for four scalar steps, which duplicates what a
  `Scalar.require` / `Scalar.ite` combinator would give (§5).

## 2. ELF (Q3)

| | Size | sha256 | Source |
|---|---|---|---|
| 11dbdaf (= 362edcb) | 28,192 B | `3a192ca52770cf4126815588b67fb15252820f3eb986fcefbc8244477ffd4646` | existing `build-tree/frozen-5803a0d/insurance_module.so` |
| 677ca71 | **28,808 B** | **`4064730e7a9c570b5dd0b3a95879279d18ddf53893fdc15670c65e584ccbaacb`** | existing `build-tree/bc2a0c6/src/build/` (HEAD 677ca71, built at 06:39Z by another session); equals the new pin (`TypedCertifiedInsuranceModule:13-14`, `TypedCertifiedIndex`) |

I did not build either ELF. `.text` grows 0x6cd0 → 0x6f38 (+616 B, +76 insns). The comparison was `llvm-objdump -d`,
normalised for branch/call offsets.

**Scope.** Everything outside the Op 2 handler is identical up to offsets (old insns 1270-1794 vs new 1185-1870),
except two removed noinline helpers:
- `exitCapLimit` / `commitExitQueue` (old 876-941), now inlined;
- the `checkTokenOr2022ProgWithErr` wrapper (old 1016-1033), replaced by two `keyIs*` calls read as Bools.

### 2a. Op 2 handler, old vs new

| Step | 3a192ca5 | 4064730e | Observable? |
|---|---|---|---|
| `n < 10` | `0x300000000` | same | no |
| `ix.len < 9` | right after `n`, **before** the dup markers | **after** the 10 dup markers (`CpiUpdate2.run`) | **error precedence only**: an ix of 1-8 bytes with a duplicate among the 10 accounts now returns 109, not `0x300000000` |
| 10 × dup marker | 109 | same | no |
| pool key == receipt key | (none) | **new** → 109 | no: unreachable once slots 0/1 carry no dup marker |
| writable pool / receipt, owner signer, `checkInsPool`, core / dex / mkt / mint key binds, receipt owner / len 136 / magic / pool / owner | same codes, same order | same | no |
| burn > 0 (ix data bytes 1..9), minPayout (bytes 9..17 iff len 17), `cur ≤ tot`, `burn ≤ cur`, `tot > 0` | same | same | no |
| clock syscall | only if `cd > 0`, again inside `exitCapLimit` if delay > 0 | **once, unconditionally**, after all reads | CU only (instant pools with `cd = 0` now pay one clock syscall) |
| market read | after the cooldown / cap checks | before them (all reads first) | no: reads only, still guarded: `pubkeyEq(mkt.owner, core)` then `jge data_len, 0x1d0` (464), **then** `ldxw magic` / `ldxdw id` at `[mkt+0x58/0x60]` |
| cooldown (overflow → 24, else 505), cap (511 / 512 / 513, `mulDiv`), live `mulDiv`, min | same codes, same order | same | no |
| minPayout (515) → stores → writable ×4 (`0x400000000`) → token (120) | stores **between** minPayout and the gates | all gates **before** any store | no: an error aborts the tx |
| receipt stores | shares, minShares, (if delay > 0: pending, then reqSlot / unlock / cap 0 or cap −= capLimit) | all 6 words stored unconditionally (old values when delay = 0) | no: the final bytes are identical |
| CPI | Core op 9 / 25, 7 metas (dex, mkt, pool, dest, mint, vault, token), seeds `"ins_pool"/"buf_pool"`, mkt key, `pool+8` (cooldown), `pool+152` (delay), bump (`pool+4`) | same | no |
| event | `log64(53, burn, payout, newTotSh, ins)` | same | no |

**Conclusion.**
- **ABI:** unchanged (10 accounts, ix `[2, burn]` or `[2, burn, minPayout]`).
- **Behaviour:** the same success effects, the same CPI and the same event. Failure codes are unchanged except on the
  double-fault class above.
- **#234 guard:** present in the certified bytes.
- **Deployment:** r16 mainnet still runs 85709e4's `6602dad3…` (28,056 B), with the hoisted market loads (#235 comment
  by Solizardking).

### 2b. #235 in the bytes and in the source

**Bytes (objdump):** all market data loads sit behind the owner check and `data_len >= 464`, which matches the
proof (`withdraw_bounded`).

**Source** (`IM:282-287`; not traced in the disassembly, because `cpiWithdrawInsurance` is an unchanged noinline
helper): the CPI path also reads pool data, outside `u.read`:
- `writeInsPoolPdaSeedsD` does `loadU64 delayPtr` = `pool.data + 152` to choose the 4- or 5-seed signer;
- the syscall reads the cooldown / delay seed bytes in place.

These are in bounds because `read` checked `pool.data_len >= 168`, but they are **not covered by `Bounded`**. PROOFS.md's
"zero account reads in `withdrawAfter`" is therefore inaccurate (§5).

### 2c. AnTT certified Withdraw (read-only)

I read `build-tree/svm-antt` `src/sBPF/InsFull.antt:107-190` (`withdrawPre` / `withdrawInv`, last touched in ce41239).
The `svm-antt-sbf` copy is identical. The `-rt` / `-opt` / `-core` copies differ only in the older
`depositL` / `withdrawL` split.

| AnTT `withdrawL` | lean 677ca71 | Match |
|---|---|---|
| `req (10 ≤ nacc ∧ 9 ≤ ixlen) E_IXDATA` **first** | `n ≥ 10` first; `ix.len ≥ 9` **after** the dup checks | **differs on error code** when `ix.len < 9` and an alias exists (AnTT `E_IXDATA`, lean 109). Status and state are the same. Old lean (3a192ca5) matched AnTT here |
| pairwise key-inequality → `E_ALIAS` (109) | dup markers → 109, then pool ≠ receipt → 109 | yes, equivalent under Agave serialization |
| writable 0/1, signer 2, owner, len ≥ 168, magic, key binds 500/501/`E_MKTMM`/503, receipt owner / len / magic / pool / owner | same order and codes | yes |
| burn, minPayout, `E_PARAMS`, `E_NONZERO` / `E_FUNDS` / `E_NONZERO` | same | yes |
| `clock 2 3` unconditional | clock unconditional (new) | yes. Old lean read it conditionally, with the same value |
| cooldown `noCarry` → `E_OVERFLOW`, 505; delay → 511 / 512 / 513, `mulDivF` cap | same | yes |
| market: `owner == key 9 ∧ 464 ≤ dlen` then magic / id then cash 184 / 400 | same guard and offsets | yes |
| `mulDivF` live, min, `req (minPayout ≤ payout) 515` | same | yes |
| writes, then (if payout > 0) writable 3/4/5/7, token 120, CPI 9 / 25 with 4/5 seeds | gates before the writes | the same observable result |
| `log5 53 burn payout newS cash` | same | yes |

**Verdict.**
- **Status, accounts, effects and CPI match for every input.**
- **The first error code differs** on `ix.len < 9 ∧ duplicate account`.
- The devnet AnTT InsFull pairing was run against an older lean ELF (`2e5dab47…`). A re-pair against `4064730e…` should
  give 0 state mismatches, and one error-code mismatch class if that case is in the corpus.

## 3. #235 done-check (Q2)

The done-check reads: "a lemma in the model shows a load past `data_len` faults, and the guarded insurance handlers
re-prove against it. The unguarded pre-dae6a4c handler should fail to prove its success claim on a closed market."

| Clause | Status |
|---|---|
| Model: a load past `data_len` faults | **unmet**. `rawLoadU64` / `slotByte` are unchanged (lean-svm pin 955345a) |
| Bounded-path substitute: Withdraw's reads proved within `data_len` | **met for `u.read`**: `withdraw_bounded` covers every check and field read, including the market reads, on every path, rejection included |
| The unguarded handler fails to verify | **met inside the kit**: `unguardedWithdraw_not_bounded` (unconditional), so `verify_local` / `run_error` cannot be instantiated for it. Outside the kit, an unguarded body would still pass the raw SolanaM proofs (all backward `compiled_*`, `handleWithdrawK_minPayout_enforced`, the paying path), since none consumes `Bounded` |
| Withdraw `after` | **outside `Bounded`**: one pool-data load (`delayPtr`) plus the seed bytes read by the syscall. In bounds by the `read` size check, but not by theorem (our ef1d4c6 caveat 5 stands) |
| Other handlers named in #235 (Vault Op 9 / 3 / 4, Reward SubmitBid, Core CloseAccount) | unchanged |

**#235 is not closable as written.** It is closable for InsuranceModule Withdraw if the owner accepts the bounded path
as the resolution, since the closed-market success claim is the zero-payout path and that path is kit-only.

The issue stays open for:
1. the model clause, or an explicit decision to adopt the bounded path;
2. putting the paying path on `verify_cpi`, so that `Bounded` gates positive payouts too;
3. the Vault / Reward / Core handlers.

**#234.**
- The program fix (dae6a4c), the certified bytes (§2a guard) and now the forward proof (`withdraw_reaped_zero` +
  `withdraw_zero_refines`, with `request_bounded` / `close_refines` for the other two steps of the story) cover the
  user story at source level.
- **What remains:** the composed reaped-market theorem, an ELF link for the zero path, and the deployed r16 bytes
  (unguarded, upgrade key burned, fixable only by a new round).
- **Closable on source + proof if the owner accepts that.**

## 4. Ledger and LOC (Q4)

**Checker before the review:**

```
LEAN_REPO=/home/ubuntu/build-tree/read-bec5e1c scripts/proof-ledger-check.sh 11dbdaf
LEDGER 11dbdaf: 20 same, 0 changed, 0 missing-unreviewed, 201 replaced-ok, 539 replaced-WEAKER
LEAN_REPO=/home/ubuntu/build-tree/read-bec5e1c scripts/proof-ledger-check.sh origin/main   (origin/main = 677ca71)
LEDGER 677ca71: 20 same, 11 changed, 28 missing-unreviewed, 172 replaced-ok, 529 replaced-WEAKER
```

So all 39 moved rows come from 677ca71. For every row and every pinned replacement, I compared statement text and
section ctx at 11dbdaf and 677ca71 (`proof_ledger` index, both revs):
- **38 rows:** statement text and ctx identical.
  - **`explain_tdeps`:** only `handleWithdrawK`'s body (`Withdraw*` defs new; `exitCapLimit` / `commitExitQueue` /
    `marketCash` GONE).
  - **Close / request rows:** also `InsuranceModule.quote`, a textual `Query.specialize` → `specialize`.
  - **ELF row:** also `expectedElfSize` / `expectedSha256Hex`.
  - **Verdicts:** kept (10 WEAKER, the rest ok).
- **10 WEAKER payment rows** (replacements `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger`): statement text
  is identical, but `Entry` gained `distinct` (§1c). **Still WEAKER**, with the note.
- **`TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced`:** its replacement's statement was rewritten (§1e).
  **STRONGER kept.**
- **Restored:** none. Two candidates:
  - `handleWithdrawK_rejects_below_minPayout`, which needs the exact error code;
  - the `legacy9` row, a model equivalence.

  **The minPayout row looks restorable with a short corollary.**
  - `CpiUpdate2.run_error` (QCU, public) preserves the **exact** error code whenever `eval` rejects.
  - With `withdraw_route` + `Query.decodeSlots` + `withdraw_bounded`, it gives: under `Prefix 10` + tag 2, if
    `withdrawComputeEval` throws `minPayoutNotMet`, then dispatch returns that code.
  - `withdraw_zero_refines` (where `zero` is vacuous when eval fails) adds "accounts unchanged".
  - Nobody states this corollary, so the row stays WEAKER. It is an ask in the #232 comment.

**Checker after the review:** **20 same, 0 changed, 0 missing-unreviewed, 201 ok, 539 WEAKER**. The selftest passes.

**Files:**
- `make_replacements.py`: new section "11dbdaf..677ca71".
- `replacements.tsv`: regenerated at 677ca71 (the reviewed_at column and header are re-stamped for all rows, as on
  every regeneration).
- `ledger.tsv`: unchanged by this review commit. The tool-fix follow-up re-derives its `deps` / `tdeps_fp` columns (§4a).

**LOC:** Verify is 45,046 (+1,244). 11dbdaf itself was +64 over 5803a0d's 43,738.

### 4a. Ledger tool gap (`closeAction.run` not followed)

`Index.deps` tokenises dotted names as one token (`closeAction.run`). `resolve_def` then fails on `….closeAction.run`,
so the local `closeAction` / `cancelAction` defs never enter a closure.

`(withdrawAction kind).run` **is** followed, because the parenthesis splits the token, and that is why the Withdraw
defs show up in §4. Op 3 (`closeAction.run`) and Op 5 (`cancelAction.runEntry`) are still unfingerprinted.

**Fixed in the follow-up commit.** When a dotted token does not resolve, `Index.deps` (`scripts/proof_ledger.py`)
falls back to its longest resolvable prefix. `closeAction` / `closeQuery` / `closeWrites` / `cancelAction` /
`cancelEntry` are now in the closures of `close_refines` / `close_enabled` / `cancel_verified`.
- **`ledger.tsv`:** `deps` / `tdeps_fp` re-derived at each row's baseline rev (`refresh-ledger`; statements untouched).
  The 20 FOUND-SAME rows stay SAME.
- **`replacements.tsv`:** re-pinned at 677ca71. This is a pure re-hash at the reviewed rev, with no content change
  between pin and check.
- **Checker:** after the fix it is again 20 same / 0 / 0 / 201 ok / 539 WEAKER, and the selftest passes.
- **Before the re-pin:** 13 changed / 35 missing, all of them fingerprint-algorithm churn.
- **Fallback audit:** I replayed `deps()` over every decl at 677ca71, keeping only tokens that the fallback alone
  resolves. 145 distinct prefixes resolve:
  - constants such as `BPS_DEN.toNat`, `MAX_LEGS`, `CertifiedTarget.*`, `portfolioLayout.*`;
  - structure projections such as `Ready.*`, `Entry.*`, `Checks.*`;
  - `*Action` defs: `closeAction`, `cancelAction`, `windDownAction`.

  All of these were silently missed before. The worst case is a binder that shares a def's name (`credit`, `debit` →
  `Kit.credit` / `Kit.debit`). That over-includes, so it gives a false positive and never a miss. Prefixes in
  `LEAN_KW` or shorter than 2 characters are skipped. The 20 FOUND-SAME rows stay SAME after `refresh-ledger`.

## 5. Slop / weakening / trust

**Build status is upstream's claim.** No Lean was compiled here. The added lines contain no `sorry` / `axiom` /
`admit` / `native_decide` / `implemented_by` / `extern` / `unsafe` / `opaque`.

**Items:**
- **5a. Half migration.** `verify_cpi` has no instance. For positive payouts, Withdraw is still proved by a raw unfold
  of `CpiUpdate2.run` (`paying_withdraw_reaches_core`). The kit's CPI half (and our caveats 1/2/3) remain untested
  against a real instance.
- **5b. Two hand unfolds of the same query.** `Kit.withdrawQueryRun_ok` (AIS, backward, ~125 lines) and `hQuery` in
  `paying_withdraw_reaches_core` (WFWD, forward, ~100 lines) both step through `withdrawQuery` bind by bind. The
  forward one could be a corollary of the backward facts plus `Query.valid`, or a lemma generated once per query.
  This is the main LOC driver.
- **5c. Hand-written Scalar triples.** `withdrawCheckCd*`, `withdrawCap*`, `withdrawGates*` and `withdrawCompute*`
  each pair a `Run` and an `Eval` with a 15-25 line `valid` proof (~200 program lines). lean-svm `Scalar` combinators
  for `require` / `ite` / bind would remove them.
- **5d. PROOFS.md overclaims:**
  - "zero account reads in `withdrawAfter`": wrong, see §2b;
  - `withdraw_zero_*` covers "instant pools": only at payout 0;
  - "SIMD-0460 read bounds on every path" is true only for `u.read`.
- **5e. `Entry.distinct` is assumed, not derived** (§1c).
- **5f. Error precedence change vs AnTT and the old ELF** (§2a / §2c): lean now returns 109 before `0x300000000` on a
  short ix with a duplicate account. If ABI-identical-with-AnTT is a goal, move `ix.len ≥ 9` back before the dup loop,
  or make AnTT follow.
- **5g. No ELF link for the zero path.** There is no `withdraw_zero_checked`, though Op 3 has `close_checked`.
- **5h. No consumer.** `withdraw_zero_ledger` is not a step of any `ExitStep` / `LedgerTrace` (#232 ask 4).

**Distinct new findings to file:** none. §5a-5h are proof-presentation or slop items with no user-flow money gap
(memory: user-action gaps only). They go in the #232 / #235 comments below.

## 6. Suggested comments (for the user to post, if they choose)

### #232

> 677ca71 moves InsuranceModule Op 2 (Withdraw) onto `Query.CpiUpdate2`. This is P4 Half 1, and the first
> `CpiUpdate2` instance.
>
> **What landed:**
> - `withdraw_bounded` (`Bounded`, including the guarded market reads) and `withdraw_layout` (`Safe`).
> - `withdraw_route`.
> - A zero-payout forward package via `verify_local`: `withdraw_zero_verified` / `_refines` / `_ledger`, with
>   `withdraw_reaped_zero` discharging `payout = 0` on a reaped market.
> - A #235 negative witness: `unguardedWithdraw_not_bounded`.
> - **ELF:** 28,808 B `4064730e…aacb`. The diff is confined to Op 2, with the same success effects, CPI and event 53,
>   and the ABI is unchanged.
> - **Ledger:** 39 rows re-pinned, 0 restored, 0 weakened. Verify +1,244 (45,046).
>
> **Caveats:**
> 1. **The CPI half isn't instantiated.** `verify_cpi` / `ledger_cpi` / `protects_cpi` have no use. Positive payouts are
>    still the raw `paying_withdraw_reaches_core` unfold feeding `linked_withdraw_of_ledger`. So `after_ok` /
>    `after_req` are neither discharged nor assumed, and the kit's CPI composition is still untested on a real handler.
>    The earlier asks stand:
>    - a pre-state lemma for `after_ok` / `after_req`;
>    - a `splTransfer` ↔ `splTokenTransferV1` refinement;
>    - Core as a `Contract` instead of a pass-through.
> 2. **New premise.** `Entry.distinct` (pool key ≠ receipt key, `PromiseInsBufWithdrawFwd.lean:128`) is a new assumed
>    premise of `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger`. In that serialized context
>    (`specs = b.specs`), it follows from `Entry.nd 0/1`, `txAccSpecs_nonDup_key_ne` and `AccountImage.of_input`, so
>    please derive it there instead of assuming it.
> 2b. **Restore the minPayout rejection.** A short corollary would restore `handleWithdrawK_rejects_below_minPayout`
>    (WEAKER since ca1d7ab):
>    - premises: `Prefix 10` + tag 2 + `withdrawComputeEval = .error minPayoutNotMet`;
>    - conclusion: dispatch returns exactly that code and accounts are unchanged;
>    - proof: `CpiUpdate2.run_error` + `withdraw_route` + `withdraw_bounded`, plus `withdraw_zero_refines` for the
>      frame.
> 3. **Duplicated unfolds.** `withdrawQuery` is unfolded by hand twice: `Kit.withdrawQueryRun_ok` backward, and
>    `hQuery` forward in `paying_withdraw_reaches_core`. The four Run / Eval / valid scalar triples in
>    `InsuranceModule.lean` (~200 lines) want `Scalar.require` / `Scalar.ite` combinators.
> 4. **PROOFS.md overclaims:**
>    - "zero account reads in `withdrawAfter`" is wrong: `writeInsPoolPdaSeedsD` loads `pool+152`, and the syscall
>      reads the seed bytes from pool data.
>    - "instant pools" holds only at payout 0.
> 5. **Missing pieces:** no `withdraw_zero_checked` (ELF link) and no composed reaped-market theorem. Withdraw is not a
>    step in any `ExitStep` / `LedgerTrace` (ask 4).
> 6. **Error precedence changed.** `ix.len ≥ 9` now runs after the 10 dup-marker checks (inside `CpiUpdate2.run`), so a
>    short ix with a duplicate account returns 109 instead of `0x300000000`. The new pool == receipt compare is
>    unreachable after the dup check. AnTT's `InsFull` still checks `ix.len` first.
>
> (Review: percolator-cli proof-ledger/REVIEW-677ca71.md.)

### #235

> 677ca71: Withdraw (Op 2) is on `Query.CpiUpdate2`.
> - **Proved:** `withdraw_bounded` proves every `u.read` access (account checks and the guarded market magic / id /
>   cash reads) within `data_len` on all paths.
> - **Negative witness:** `unguardedWithdraw_not_bounded` proves the pre-dae6a4c shape is not `Bounded`, so it can't
>   use the kit.
> - **In the certified ELF `4064730e…`,** the market loads sit after `owner == core` and `data_len >= 464`.
>
> Not closable yet:
> - **Model unchanged.** `rawLoadU64` / `slotByte` still return values past `data_len`.
> - **Only the zero-payout and rejecting paths consume `Bounded`.** Both go through `verify_local` / `run_error`, and
>   `zero` is vacuous when eval fails. The paying path and every
>   backward theorem (`compiled_withdraw_*`, `handleWithdrawK_minPayout_enforced`) are raw SolanaM proofs that an
>   unguarded body would still pass.
> - **`withdrawAfter` reads pool data outside `Bounded`:** the `delayPtr` load in `writeInsPoolPdaSeedsD`, plus the seed
>   bytes. These are in bounds by the `read` size check, but not by theorem.
> - **Unchanged:** Vault Op 9 / 3 / 4, Reward SubmitBid and Core CloseAccount.
>
> If the bounded path is the intended resolution, the Withdraw part needs `verify_cpi` for positive payouts. The rest
> is the other handlers.

### #228

> 677ca71 (Op 2 → `CpiUpdate2`):
> - **Gap 2 (zero payout, including the #234 reaped market) is closed forward at tx level:** `withdraw_zero_refines`
>   (Prefix 10 + `payout = 0`), and `withdraw_reaped_zero` discharges `payout = 0` when `c.accts mkt = none`.
>   - Success is characterised only as `withdrawAction.eval = .ok`. There is no unfolded `withdraw_enabled` iff like
>     `close_enabled`.
>   - The composition isn't stated, and there is no ELF link.
> - **Gaps 1, 3, 4, 5, 6 are unchanged.** `Entry.queued` still requires delay > 0 for positive payouts.
> - **New premise:** `linked_withdraw_of_ledger` / `delayed_settlement_of_ledger` gained `Entry.distinct` (pool ≠ receipt
>   key). It is derivable in that serialized context via `txAccSpecs_nonDup_key_ne`, but not derived.
> - **Ledger:** the 10 rows stay WEAKER.

### #234

> 677ca71: the program fix from dae6a4c is now proved forward on the serialized tx.
> - **Withdraw on a reaped market:** `withdraw_reaped_zero` + `withdraw_zero_refines` / `withdraw_zero_ledger` give
>   `payout = 0`, the share burn commits, and no CPI runs.
> - **The certified ELF `4064730e…`** keeps the guarded order: owner, then `data_len >= 464`, then the magic / id
>   loads.
> - **With `request_refines` (Op 4, `request_bounded`) and `close_refines` (Op 3),** the user story (queue → burn →
>   reclaim rent on a closed market) is covered at source and proof level.
> - **What remains:** a composed theorem plus an ELF link for the zero path. The deployed round-16 bytes (85709e4,
>   `6602dad3…`) still hoist the loads, and their upgrade key is burned.
>
> Closable on source + proof, if the deployment side is tracked separately.

### #238

No comment suggested. Untouched: `navFit` and the three checked adds are unchanged.

## 7. Verdict

1. **Q1. Half migration.**
   - **Zero-payout Withdraw:** kit-verified at tx level (`verify_local`), with #234 reaped-market zero payout proved.
   - **Paying Withdraw:** still the e0db2ac raw path. `after_ok` / `after_req` are neither discharged nor assumed, and
     `splTransfer` is not linked.
   - **Ledger-derived results:** statement text unchanged, plus one new derivable premise `Entry.distinct`.
     `navFit` / #238 untouched.
2. **Q2. #235:** `Bounded` is proved for `u.read`, with an unconditional negative witness. The model, the paying path,
   the `after` reads and the other handlers are still open, so **not closable as written**. **#234:** closable on
   source + proof.
3. **Q3. The ELF is 28,808 B `4064730e…`**, equal to the local build.
   - Only Op 2 changed, with the same success / CPI / event / ABI.
   - The guard is present.
   - Error precedence changed for short-ix + duplicate, which also breaks literal AnTT error-code parity there.
     Status, state and effects still match AnTT.
4. **Q4. Ledger: 39 rows re-pinned, 0 restored, 0 weakened**, giving 201 ok / 539 WEAKER. Verify is +1,244 = 45,046.
   The dotted-reference tool gap is §4a.
5. **Q5. No new issue.** Comments for #232 / #235 / #228 / #234 are in §6.

## Files

- `proof-ledger/REVIEW-677ca71.md` (this file).
- `proof-ledger/make_replacements.py` (section "11dbdaf..677ca71").
- `proof-ledger/replacements.tsv` (regenerated at 677ca71, then re-pinned by the tool fix).
- `proof-ledger/ledger.tsv` (tool fix: `deps` / `tdeps_fp` re-derived at each baseline rev; statements untouched).
- `scripts/proof_ledger.py` (tool fix: dotted references fall back to the longest resolvable prefix; §4a).
