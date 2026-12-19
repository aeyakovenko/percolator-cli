# Clean-room Lean guarded-arith VC: results (2026-12-19)

**Question.** Lean 4.37.1 core automation plus one generic rule ("a checked add/sub whose guard already passed reads
as exact arithmetic"): does that make per-instruction invariant proofs over byte-level Solana-style accounts cheap?

**Verdict: PASS on the pre-registered bar, with caveats.**

- Each handler's invariant step is **2 lines**: the statement plus one tactic line (3 lines at 100-column
  normalisation).
- The pre-registered promise (invariant statement, deposit and withdraw steps, trace) is **28 lines** (34 normalised).
  Adding a third handler (request) cost 2 more step lines and 1 more trace line, for 31.
- No generic lemma was out of reach.
- Automation used: `simp`, `omega`, `decide`, and `native_decide` in tests only. `grind` and `bv_decide` were not used.

**Caveats on what the PASS rests on.**

- **The ≤3-line steps depend on the generic `ledger_vc` tactic.** Written out without it (commit 63d35bc), the steps
  were 4 lines (withdraw) and 5 lines (deposit); at 100 columns, 6 and 8. Both are still under the MISS line of 10.
- **At 100-column normalisation the promise is 34 lines**, slightly over the ~30 bar.
- **Each handler carries hidden proof-directed effort.** Its named values must be tagged `vc_unfold`, `vc_leaf` or
  `vc_branch` for the tactic. Those tags count in the "handlers (program)" bucket: one attribute per named value.

**Setup and counting.**

- Toolchain `leanprover/lean4:v4.37.1`, core Lean only: no Mathlib, no Std import. `Attr.lean` does `import Lean`,
  for `register_simp_attr` only.
- Numbers come from `python3 tools/loc.py [-v]`, closure_loc style: every declaration's non-blank, non-comment lines,
  statement included.
- Clean room: only our own AnTT sources were read (InsDecl, InsDecl2, ShareSumD, ZTS.md, and DeclVC for design).
  Nothing was transliterated.

## Numbers (measured)

| bucket | lines | lines @100 col | what |
|---|---:|---:|---|
| generic layer | 163 | 171 | bytes (u64 LE over `ByteArray`, read-after-write same/disjoint, size), the declared-handler language (V/C with wrapping `% 2^64` add/sub, `mulDivF` + floor spec), `run`, `run_ok`, the read-off (`lastW`/`rdPost`/`rd_applyW`), frames, the exactness rule (`wsub_exact` + `vc_disch`, 6 lines) |
| ledger shape (generic, once) | 107 | 121 | `ledger_two` (one receipt and its pool change, all else framed, so one linear VC), `ledger_decl`, `keeps_of_decl` (the VC theorem), `LedgerVC`, the `ledger_vc` tactic. This is the analogue of AnTT's DeclVC `ledger-two`/`ledger-decl`, also counted as generic there. |
| handlers (program, not proof) | 66 | 71 | deposit (23 checks, 6 writes, 2 branches), withdraw (14 checks, 2 writes), request (18 checks, 4 writes), error codes |
| **promise (pre-registered: 2 handlers)** | **29 (28 + 1)** | **35** | invariant statement 10 (`POOL`, `RECPT`, `isPool`, `isRec`, a Decidable instance, `sh`, `tot`, `Ledger`), `Keeps` 2, **`deposit_keeps` 2**, **`withdraw_keeps` 2**, trace 13 (`Op`, `Op.h`, `Reach`, `ledger_trace`). The trace includes request's case: +1 line over the 2-handler 28. |
| promise: request step (extra) | 2 | 3 | `request_keeps`: the third handler, proved by the unchanged tactic on the first try |
| tests | 50 | 53 | 11 `#guard` behaviour cases and the negative control |
| ablation | 15 | 17 | checked ablations (below) |

The step proofs, in full:

```lean
theorem withdraw_keeps : Keeps withdraw := keeps_of_decl withdraw 1 0 (by decide) (by decide) fun e ok => by
  ledger_vc
theorem request_keeps : Keeps request := keeps_of_decl request 1 0 (by decide) (by decide) fun e ok => by
  ledger_vc
theorem deposit_keeps : Keeps deposit := keeps_of_decl deposit 1 0 (by decide) (by decide) fun e ok => by
  cases h1 : evalC e Dep.first <;> cases h2 : evalC e Dep.fresh <;> ledger_vc
```

- **The `(by decide) (by decide)` premises** decide the declaration's shape: every write targets the receipt or the
  pool, offsets are 8-aligned and in range, and the pool is not written below offset 8 (its magic).
- **The invariant is the full ShareSum shape.** For every pool and every Nodup list of live receipts naming it, the sum
  of shares is ≤ the pool total. A fixed receipt list is not preserved by withdraw: burning from an unlisted receipt
  lowers the total but not the sum.

**Check times.** Load average was 57–73 on 64 cores, so these are noisy. Times are for `lean` per file, measured in
two runs.

- Bytes 0.9–2.5 s, Decl 0.8–2.2 s, Ledger 0.8–1.7 s, VC 1.2–2.3 s, Ins 0.5–0.9 s, **Promise 2.1–3.0 s**, Tests
  1.2–4.0 s, Ablation 1.9–4.3 s, Attr 1.6 s (20 s on its first build: `import Lean`).
- Incremental `lake build` of everything takes about 4–13 s.
- The heaviest single kernel check is about 1 s (deposit's step); each simp call is ≤ 0.2 s.
- No step limit or heartbeat limit was hit in the final proofs.

**Axioms.** `ledger_trace`, `deposit_keeps`, `withdraw_keeps`, `request_keeps` and `ledger_two` depend only on
`propext`, `Classical.choice` and `Quot.sound`. `native_decide` appears only in the negative control in `Tests.lean`.

## Behaviour sanity (the model is not vacuous)

`#guard` checks these concrete runs, on byte-level accounts built with `wr64`:

- withdraw: success (8000 / 3000), underflow → `E_FUNDS`, zero burn → `E_PARAMS`;
- deposit, first deposit into a fresh receipt: minted = amount − 1000, total = nav + amount, giving 5000 / 4000;
- deposit, first deposit with amount 1000 → `E_PARAMS`;
- deposit, regular: minted = 3000·10000/20000 = 1500, giving 11500 / 6500;
- deposit, receipt-shares overflow → `E_OVERFLOW`; pool-total overflow → `E_OVERFLOW`; receipt names another pool →
  `E_POOLMM`;
- request: success, with the ledger fields unchanged; more shares than held → `E_FUNDS`.

**Negative control (`depositBad_breaks`, proved).** A deposit that credits the receipt but not the pool total does
NOT satisfy `Keeps`. Starting from a pre-state with no live receipt, where the ledger holds, one run leaves receipt
[2] holding 20000 against a pool total of 10000.

## What the exactness rule does, measured by ablation (`Ablation.lean`, checked)

1. **Withdraw needs the rule, or one hand-written unwrapping line.** The machine sub is `(v + (2^64 − burn)) % 2^64`.
   omega reads `%` by a literal natively, but it does not know a field read is < 2^64.
   - Without the rule the step fails (A1).
   - Supplying the two u64 bounds `rd64_lt'` of the subtracted-from reads by hand makes it pass again (A1': 1 extra
     line, 2 facts). That line is the guard-unwrapping cost the rule removes.
   - With the rule, `wsub_exact` fires, and `vc_disch` discharges its guards: `b ≤ a` by omega from the decoded checks,
     `a < 2^64` by `rd64_lt'`.
   - The guard on the pool sub is transitive: there is no `noBorrow S burn` check, only `burn ≤ v` and `v ≤ S`, as in
     the real handler. A syntactic "the check is in the list" rule would not fire there; the Nat-level conditional
     rewrite with an omega discharger does.
2. **Deposit needs no rule, in any of its 4 branch arms (A2).** Every add carries its own no-carry guard, and omega
   reads `(a + b) % 2^64` natively once `a + b < 2^64` is in context. `amount − 1000` has a literal subtrahend, which
   simp folds to `(amount + 18446744073709550616) % 2^64`, also omega-readable. **So the rule's working content is
   the u64 bound on the minuend of a sub; a guarded add needs nothing.**
3. **The branch split is needed (A3).** omega does not case on `if`. Deposit's `cases h1 … <;> cases h2 … <;>` prefix
   is the branch-unwrapping cost, about half of one line. Arm values read off as `if c then x else y` with exact arms
   once each arm's guarded checks (`when g c`) are decoded.

**Guard unwrapping inside the steps is 0 lines.** AnTT spent 6–15 lines per value fact (statement plus read-back, with
`(a+b) mod 2^64` guards and fork joins). Here generic pieces absorb that cost:

- `rdPost`/`rd_applyW` read a post-state field off the declaration as the last declared write's value (30 lines,
  once). Per-handler read-back is 0 lines because simp evaluates `lastW` on the concrete write list.
- `wsub_exact` and `vc_disch` (6 lines, once) handle the sub guards; omega handles the add guards for free.
- `ledger_decl` (once) handles frames, owners, sizes and the pool magic.

For comparison, AnTT's measured deposit glue was 78 lines for facts plus footprint. AnTT's ShareSumD was 65 lines with
the deposit/withdraw/close steps still as hypotheses, projected at 120–130 lines.

## What made it work, and what is still hard

The design choices that removed AnTT's costs:

- **Pre-state values.** Values form a pure expression AST over pre-state reads, with no mutable locals store, so the
  ZTS fork-join problem cannot arise.
- **Branches as values.** A branch is a value-level `ite`, and a check inside an arm is a flat guarded check
  `when g c`.
- **Simultaneous writes.** All writes are evaluated against the pre-state.

Development pitfalls. These are observations: the causes were not fully isolated.

- **`decide` stops reducing.** With comparison checks written as `decide (x ≤ y)`, `decide_eq_true_eq` stopped firing
  once simp had unfolded a non-reducible name inside `x`. The fixes that worked: `Env.acct` became an `abbrev`, and the
  declaration is decoded in two passes, composite names first and leaf reads later (the `vc_unfold`/`vc_leaf`
  attributes).
- **`simp [*]` blows up.** With all decoded checks in context, it took over 60 s in the first-deposit arm and caused a
  kernel deep recursion. `simp [ok]` plus `split` takes 2 s.
- **Abandoned variants.**
  - Named wrapping functions (`wadd`/`wsub`) with the exactness rule applied `at *` to split hypotheses: order-dependent
    and slow (about 5 min).
  - `Nat.ble`-based checks: hit a kernel deep recursion.
  
  The final code keeps the literal `% 2^64` form.
- **Concrete facts in tests are slow.** Kernel `decide` on concrete `ByteArray` runs was killed after more than 5 min,
  and `native_decide` on `isPool`/`isRec` facts did not finish in 2 min. The negative control therefore uses
  `native_decide` on plain Nat equalities, each under a second.

Still hard, not covered here:

- **Non-linear facts.** `mulDivF` stays opaque, and ShareSum uses none of its floor spec (`mulDivF_mul_le` is
  unused). NAV/payout promises (payout ≤ burn·NAV/S) would feed it as a hypothesis to omega over the atom; that is
  untested.
- **Branch splits are manual and exponential.** The per-handler `cases` prefix grows as 2^branches. An automatic
  split on `evalC` conditions inside the tactic is the obvious next step; it is not built.
- **Two-account steps only.** `ledger_decl` covers one receipt plus its pool, with a pool account present.

## Does it generalise to the full module? (projection, not measured)

Measured evidence so far: a third handler (request, which writes only the receipt's queue fields) went through the
unchanged tactic on the first try in 2 lines. For the remaining ops:

- **cancel** has accounts receipt and owner only, with no pool. `LedgerVC` requires a pool account (size ≥ 168,
  distinct key), so `keeps_of_decl` does not apply as is. It needs a frame-only variant: no ledger field written,
  hence the ledger is kept. Projection: about 10 generic lines, then a 2-line step.
- **close** (the receipt dies: shares must be 0, magic set to CLOSED, lamports moved) needs a "one receipt leaves"
  variant of `ledger_two`. Projection: about 15–20 generic lines, then about 2 lines per step.
- **Ops moving shares between two receipts**, or writing 3+ ledger accounts, need a general footprint lemma.

What the model leaves out, and which must be added before trusting this at module scale:

- **Keys and magic.** 32-byte keys are modelled as `UInt64`, and the receipt's pool pointer is a u64 field, not a
  32-byte compare. Magic is u64 at offset 0, not u32 plus a u32 bucket.
- **CPI, events and the clock.** CPI and events are absent; the clock is just an account field. The Core CPI
  (deposit/withdraw token moves) is the big one: the invariant must be framed across the callee.
- **The `I + F ≥ 2^64` half-amount mint branch is absent.** Nav is a plain market field, not the saturating `I + F`
  or kind-dependent read.
- **Withdraw is the share side only.** No cooldown/delay/queue bookkeeping, no payout mulDiv, no min-payout.
  Deposit has no `minSlot`/bucket writes.
- **Writes are simultaneous on the pre-state.** That is faithful for these handlers, whose writes read only values
  computed from pre-state reads, but not for a handler that reads back its own write.
- **The world is out of scope.** No other program writes the module's accounts in this model (AnTT's trace has a
  core/vault frame for that). Failed runs are not steps, since they leave the database unchanged.
- **The program is not compiled.** Behaviour is checked by `#guard` on the model, not by diff-testing an ELF.

Main risk at scale: the decode/simp pipeline was fragile in development (the pitfalls above). The generic tactic is
now stable on 3 handlers, but every new check form or value form must survive the two-pass decode.

## Files

- `LeanVc/Bytes.lean`: u64 LE layer.
- `LeanVc/Decl.lean`: declared handlers, semantics, `run_ok`.
- `LeanVc/Attr.lean`: simp sets.
- `LeanVc/Ledger.lean`: invariant and `ledger_two`.
- `LeanVc/VC.lean`: read-off, frames, the exactness rule, `ledger_decl`, `keeps_of_decl`, the `ledger_vc` tactic.
- `LeanVc/Ins.lean`: deposit, withdraw and request declarations.
- `LeanVc/Promise.lean`: the steps and the trace.
- `LeanVc/Tests.lean`: `#guard` cases and the negative control.
- `LeanVc/Ablation.lean`: checked ablations.
- `tools/loc.py`: the counter.
