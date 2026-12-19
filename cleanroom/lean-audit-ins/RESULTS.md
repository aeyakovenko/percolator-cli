# Insurance module: Svm / Impl / Audit / Proofs split, full promise coverage (2026-12-19)

**Result.** All six insurance handlers are declared at byte level: InitPool, deposit, withdraw, close, request and
cancel. The six promise shapes plus Genesis and InitPool (11 statements) are proved, with 10 non-vacuity witnesses.
`Proofs.audit_complete : Audit.AllPromises` checks with axioms `propext`, `Classical.choice` and `Quot.sound` only: no `sorryAx`, no `ofReduceBool`, no native code. The checker runs in every
`lake build` (`Check.lean`, `#audit_check`) and fails the build on any violation.

Toolchain `leanprover/lean4:v4.37.1`, core Lean only (Init, plus `Lean` for the checker's meta code). Clean room: no
percolator-lean or lean-svm sources were read; the semantics come from our own AnTT `src/Prog/Ins*.antt`.

## Numbers (measured by the checker; non-blank, non-comment lines)

| dir | lines | what |
|---|---:|---|
| **Svm, reachable from Audit (trusted, one time)** | **110** | `Svm/Bytes.lean` + `Svm/Core.lean`: 32-byte keys, accounts (owner, lamports, data), LE n-byte `rd`/`wr`, the handler language (values, checks, effects, one optional CPI), `run`, the runtime ownership rule `OwnRule` (incl. no lamport debit of accounts a program does not own), `World`, the trace `Reach` (incl. the runtime's reap of 0-lamport accounts), and the System program's account creation used by InitPool (`H.create`, `base`) |
| Svm, rest (generic, not audited) | 352 | generic lemmas 238 (`BytesL`, `CoreL`: read-after-write, frames, the width-generic read-off `lk`/`rd_hit`/`rd_miss`, `run_ok`, lamport read-off, ownership-rule consequences) + checker 114 |
| **Impl (handlers)** | **201** | InitPool, deposit, withdraw, close, request, cancel, dispatch, layout constants and error codes |
| Impl fixtures | 54 | 21 hand-derived `#guard` behaviour cases (deposit, withdraw, close, request, cancel); the real-ELF tie-in is the ABI difftest below (Abi/, generated data, not counted) |
| **Audit** | **80** | 11 promise statements, the invariant (`Ledger`, `Inv`) and helper definitions, the liveness premises, the one named trust assumption, 10 witness statements, `AllPromises` |
| Proofs | 1049 | insurance-specific lemmas and proofs (the ledger lemmas included: `Ledger` is an Audit definition, so `ledger_mono` / `ledger_rule` / `ledger_two` live in Proofs, not Svm) |

**Ratios** (Impl = the 201 handler lines; normalised to 100 columns: Audit 108, Impl 230):

| ratio | value | note |
|---|---:|---|
| **Audit / Impl** | **0.40×** (0.47× at 100 columns) | the extra beyond the code; target ≤ 1× |
| (Svm-audited) / Impl | 0.55× | |
| (Audit + Svm-audited) / Impl | 0.95× | everything an auditor reads besides the program |
| **(Impl + Audit) / Impl** | **1.40×** | PRIMARY (team-lead): what an auditor reads per program, the program included; like-for-like with AnTT's 356 = 1.53× (AnTT's non-program part: 140 = 0.60×) |

**The 10 largest Audit definitions:**

| definition | lines |
|---|---:|
| `NV` (10 witness statements) | 12 |
| `WdBase` | 8 |
| `Conservation` | 7 |
| `ReqOk` | 6 |
| `CloseRent` | 3 |
| `Delay` | 3 |
| `Exit` | 3 |
| `AllPromises` | 3 |
| `Ledger`, `Inv`, `Genesis`, `InitPool`, `OwnerOnly` | 2 each |

**Proofs (1049), by file (checker counts):** Rq 156, Dep 132, Live 127, Safety 121, Witness 117, Wd 103, Init 98,
Ledger 83, Run 58, Inv 47, Main 7.

**Check times** (`lean` per file, load ≈ 4–7 on 64 cores):
- Witness 43 s: kernel `decide` on concrete fixture runs and reads.
- Every other Proofs file ≤ 1 s.
- Checker 1.5 s.
- ABI guard files ≤ 2 s each.

## The promises (Audit/Promises.lean)

Each promise is over one insurance instruction (`okRun W p ix db post`: `ix.prog = p ∧ Impl.ins W ix db = ok post`),
op-agnostic, or over every trace.

1. **ShareSum.** `Inv p db → Reach W p (ins W) db post → Inv p post`.
   - `Inv` = Ledger, plus every pool holds lamports, plus every live receipt names a pool. Without the last two, a pool
     re-initialised at a reaped key would inherit stale receipts.
   - **Genesis:** from a state with no module-owned account, every reachable state satisfies `Ledger`. Share-sum no
     longer assumes the invariant at genesis.
   - **InitPool (7):** under `Inv`, the new pool is a pool with total 0 that no live receipt names.
   - `Ledger`: for every pool and every Nodup list of live receipts naming it, the sum of shares is ≤ the pool total.
   - The trace includes every other program's instructions, limited only by the ownership rule (now including: no
     lamport debit of accounts it does not own), and the runtime's reaping of 0-lamport accounts.
2. **Conservation.**
   - Every module-owned account other than `ix.key 0` / `ix.key 1` keeps its bytes.
   - Withdraw: `tot post + sh pre = tot pre + sh post` (Δtotal = Δshares).
   - Deposit: Δtotal ≥ the receipt's live Δshares. A non-live (fresh) receipt counts as 0 before.
   - Only a deposit raises a live receipt's shares.
   - Only a deposit or a withdrawal changes a pool total.
3. **OwnerOnly.** A live receipt whose bytes change was signed for by its stored owner key.
4. **Receipt rules.**
   - (a) **NoDoubleClaim:** a live receipt's shares drop only in a withdraw, and by exactly the burn (so burn ≤ shares).
   - (b) **ClaimNoExit:** on a pool with no delay, the withdrawal succeeds with no prior request.
   - (c) **CloseRent:** a receipt that stops being live held 0 shares and was account 0. Account 1 is its stored owner
     and gains all its lamports; the receipt ends with 0 lamports.
5. **Delay.** When the receipt's pool has a delay, a live receipt's shares drop only when unlock ≤ `ix.slot`, and by
   at most `pending`.
6. **Liveness, pre-state premises only.**
   - **WdLive:** `Ledger ∧ WdOk ∧ CoreAccepts → ∃ post`.
   - **Exit:** `Ledger ∧ ReqOk → ∃ db1`: the request succeeds. Then for every withdrawal (`WdBase` on the pre-state,
     same pool and receipt, burn ≤ the request, slot ≥ request slot + delay) with `CoreAccepts` at `db1`, that
     withdrawal succeeds.
   - `shares ≤ total` is not a premise; it comes from `Ledger`.

Each promise has a witness in `NV`. The mapping is not one-to-one:
- nv5 (a withdraw drops a live receipt's shares on a pool with a delay) serves NoDoubleClaim and Delay;
- Conservation has two (withdraw nv2, deposit nv3).

That is: a successful run (or a reachable state) that meets its premise non-trivially.
Examples: a withdraw on a pool with delay 100 that drops a live receipt's shares, a close that ends a live receipt,
and a request then a withdrawal on one fixture.

## Trust assumptions

**Named, in Audit: `CoreAccepts W ix db`.** Core accepts this withdrawal's exact payout CPI from the state the burn
leaves (`(W (ix.key 9)).f (cpiIx ...) (applyE ix db withdraw.effs db) = ok _`). Only the liveness promises use it.

**Modelled in the audited Svm part (read as part of the 110 lines):**
- **The runtime ownership rule (`OwnRule`).**
  - Another program cannot change the owner or data of an account it does not own, nor debit its lamports.
  - An account whose owner changes ends with zeroed data. This covers a zeroed account assigned to the module, which
    is not a pool or a live receipt.
  - Every other program, Core included and also inside a CPI, is any function within this rule (`World`).
- **A CPI into the module itself fails**; this is not modelled.

**Disclosures on the statements:**
- **Exit has no interleaving.** The withdrawal runs directly on the request's post-state. Arbitrary later states are
  covered only by WdLive, from `WdOk` facts at that state.
- **Liveness assumes `Ledger p db`.** That is an invariant, not a field fact; by (1) it holds on every reachable
  state.
- **No minPayout.** `WdBase` fixes `ix.data.size = 9`.
- **The `Impl/Fixtures.lean` cases are hand-derived; the ABI difftest below ties Impl to the real ELFs.**

**Modelled for InitPool:** the System program's transfer, allocate and assign under the pool PDA (`H.create`). The
created account is owned by the module, with zeroed data, funded to `rent`.

**Not modelled (simplifications):**
- PDA seed derivation: the CPI passes the caller's signer flags, and InitPool's PDA check is absent (6 ABI cases).
- Runtime enforcement of writable flags: the handlers' own writable checks are modelled.
- Executable flags.
- Events/logs.
- Slots are Nat. The u64 bounds used appear as explicit premises (`start + cooldown < 2^64`,
  `slot + delay < 2^64`).

## ABI difftest: Impl against the real ELFs (Abi/, `#guard`, part of the default build)

**How it runs.**
- `abi/run_elf.py` runs the AnTT ABI case sets (perc-showcase `tools/sbpf/cases`) on the frozen InsuranceModule ELFs
  in the local LiteSVM harness (`sbpf-harness`), with the real Core ELF loaded for CPIs. Pairing, as in svm-antt-sbf
  `docs/RUNTIME.md`:
  - `ins-cpi-r16` on `frozen-85709e4`;
  - `ins-cpi-up` on `frozen-5803a0d`;
  - `ins-cpi-032604b` on `frozen-032604b`;
  - plus `ins-subset` (ops 3–5) on r16 and on 032604b.
- `abi/gen.py` turns each case and its ELF outcome into Lean data and one `#guard`.
- The model runs the same instruction (keys, flags, data, slot, accounts) against a do-nothing Core (`idW`).
- Agreement means the same error code, or on success the same lamports for every account and the same bytes for every
  module-owned account.

**Error codes.** `Custom(n)` maps to `n`. Builtin errors map to `k << 32`: InvalidInstructionData 3,
InvalidAccountData 4, AccountDataTooSmall 5, IncorrectProgramId 7, MissingRequiredSignature 8, NotEnoughAccountKeys 11,
IllegalOwner 18, ArithmeticOverflow 24.

| case set (ELF) | cases | match | classified mismatches |
|---|---:|---:|---|
| ins-cpi-r16 (85709e4) | 73 | 70 | 2 PDA + 1 Core |
| ins-cpi-up (5803a0d) | 73 | 70 | 2 PDA + 1 Core |
| ins-cpi-032604b (032604b) | 83 | 80 | 2 PDA + 1 Core |
| ins-subset (85709e4) | 104 | 102 | 2 VERSION |
| ins-subset (032604b) | 104 | **104** | none |

**The 229 cases of the three CPI sets: 220 match exactly** (codes and written bytes; InitPool, op 0, now included).
- **InitPool:** the three init-ok cases match byte for byte (the created 168-byte pool, its fields, and the funder's
  and pool's lamports), and so do all its error paths except the two PDA cases.
- **PDA (6 cases):** `init-e-bump` and `init-e-delay-missing`. The PDA seeds don't derive account 0, so the runtime
  rejects the System CPI (PrivilegeEscalation; r16 faults first on `delay-missing`). Seed derivation is not modelled.
- **Core (3 cases):** `dep-e-funds`. The real Core's SPL transfer fails (`Custom(1)`); the model's Core is a `World`
  parameter and the check uses a do-nothing Core.

**The fault path is now modelled** as a distinct outcome: a RequestWithdraw with 0 accounts gives `E_FAULT`
(ProgramFailedToComplete), as both ELFs do, so `dbl-op4-0acc` matches. The ins-subset on the 032604b ELF (the
reference semantics) matches 104/104.

**VERSION (r16 only, asserted as known):** `req-e-nav-overflow` and `req-ok-dead-mkt-closed`. r16 computes NAV with a
checked `I + F` and rejects a closed market; the model follows 032604b.

**Model bugs found and fixed while porting InitPool:**
- A name clash: `kind` resolved to the pool-kind value instead of the instruction's kind byte.
- A generator bug: pre-state owners were taken from the post-state output.

**Not checked against an ELF:** InitPool's System-transfer preconditions (the funder is system-owned with no data)
are in the model with code `E_SYS_FROM` = InvalidArgument; no case exercises them.

**PDA seeds** for the payout signer are not modelled. A faithful model needs SHA-256 and the ed25519 off-curve check
(`create_program_address`), which is not cheap. No promise depends on the signer, and no ABI case in scope exercises a
wrong-seed payout. The 6 InitPool PrivilegeEscalation cases are the cost (asserted as known mismatches).

## Checker output (`lake build`, Check.lean)

```
audit_complete: proved; axioms [propext, Classical.choice, Quot.sound]
LOC: Svm 462 (reachable from Audit 110; rest 352, of which checker 114) | Impl 255 | Audit 80 | Proofs 1049
(no IMPORT RULE / REACH RULE / UNUSED messages)
```

The rules:
1. **Imports.** Svm imports only core and Svm; Impl only Svm, Impl and core; Audit only Impl, Svm, Audit and core;
   Proofs anything but Check.
2. **Reach.** Every constant reachable from Audit's definitions (definition values, theorem types) lives in Audit,
   Impl, Svm or core.
3. **Axioms.** `collectAxioms Proofs.audit_complete` ⊆ {propext, Quot.sound, Classical.choice}.
4. **Line counts.** Svm reachable from Audit is the union of the reachable declarations' source ranges.
5. **Unused Svm / Proofs.** Any declaration that neither Audit nor `audit_complete` reaches is reported. Found and
   deleted: `Ok.get`, `size_set`, `nodup_iff` (Svm) and `magic_ne_zero` (Proofs). (`Post.newly` was deleted, then
   needed again for the `Inv` step.) None are left.

**Negative tests (run, then removed):**
- An `Audit/Bad.lean` importing `Proofs.Ledger` and using `Proofs.rd_zero` inside a definition failed the build with
  both `IMPORT RULE` and `REACH RULE`. The reach walk follows proofs inside definitions, because a Proofs theorem
  hid in `Audit.Bad._proof_1` until it did.
- The `sorry` stub of `audit_complete` was flagged as a forbidden axiom (`sorryAx`).

## What was hard

- **Unifier blowups (fixed).** A type mismatch against a 32-byte `rd` makes the unifier unfold it, which gives a whnf
  timeout instead of a type error (`keyAt_eq` stated for one offset only). `attribute [local irreducible] Svm.rd`
  where values are unfolded avoids it.
- **Heartbeats per declaration.** The witnesses needed one lemma each.
- **Decidable instances for `decide`.** They need `∀ i < n, …` binders and no `have`-lets (`dsimp only` first).

## Lessons

- **Module invariants.** The ledger alone is not inductive once pools can be created. A pool re-created at a reaped
  key would inherit stale receipts. The fix needs three things:
  - "every live receipt names a pool";
  - "every pool holds lamports";
  - the runtime rule that no program debits an account it doesn't own.

  A two-line Audit definition (`Inv`) and one Svm clause carry it. A spec without InitPool would have hidden this.
- **Proof strategy.** What made per-handler proofs cheap:
  - per-handler facts (`*_checks`, `*_reads`, `*_prom`) from one two-pass decode of the declared checks;
  - generic last-write read-off over the declared effects;
  - generic step lemmas (`ledger_two`, `ledger_mono`, `inv_two`, `inv_post`);
  - one `Post` record for "what survives a CPI".
- **Reading the ratios.** Most of the audit surface is the program itself (Impl). Only the extra beyond it was
  targeted (0.40×). The audited Svm (110) is one-time and shrinks per program as more programs reuse it.
- **ABI difftests catch real bugs.** Hand-derived fixtures agreed with the model by construction. The real-ELF
  difftest found:
  - an unmodelled fault path;
  - two r16/032604b version differences;
  - a name-resolution bug in InitPool;
  - two generator bugs.
- **Checker negative tests matter.** The first reach rule missed a Proofs lemma hidden in an auxiliary proof inside
  an Audit definition. Only a deliberate violation showed it.
- **Lean pitfalls** (see "What was hard"):
  - unifier blowups on wide `rd`;
  - per-declaration heartbeats;
  - `Decidable` instance shapes;
  - `decide` versus simp-unfolded instances;
  - `simp [*]` blowups;
  - a structure-instance comma before a newline doesn't parse in 4.37.

## ZTS log

See ZTS.md.
