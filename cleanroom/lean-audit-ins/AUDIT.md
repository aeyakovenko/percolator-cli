# How to audit the insurance module (worked example)

This guide is for a human auditor.
- **You read:** the program, the promise statements and a small trusted base. That is about **391 lines** in total.
- **You do not read:** the proofs. Lean's kernel checks them, and one command confirms it.

**Audience:** Rust engineers who know types and have heard of proofs, but don't write Lean. No Lean expertise is needed to audit this.

## Reading Lean as a Rust engineer (5 minutes)
- **A promise is a type.** `def ShareSum … : Prop := …` declares a statement. `theorem audit_complete : Audit.AllPromises` is a value of that type, i.e. a proof. If it compiles, the statement holds. Think of `Prop` as a type whose values are proofs, the way a `Result<T, E>` value is evidence of success.
- **Symbols:**

  | Lean | Read it as |
  |---|---|
  | `∀ x, P x` | "for every x" (a generic `fn<X>` that must work for all inputs) |
  | `∃ x, P x` | "there is an x" (someone produced a concrete value) |
  | `A → B` | "if A then B" (a function from evidence of A to evidence of B) |
  | `A ∧ B` | "A and B" (a struct with two fields) |
  | `A ∨ B` | "A or B" (an enum with two variants) |
  | `¬ A` | "not A" |
  | `≠` | `!=` |

- **Running the program:** `ins W ix db = .ok post` means "running instruction `ix` on accounts `db` succeeds and leaves accounts `post`", like `fn ins(&W, &Ix, &Db) -> Result<Db, Err>` returning `Ok(post)`.
- **`okRun W p ix db post`** abbreviates "it's our program, and that run succeeded".
- **A witness** (`NV`) is like an integration test, except it's a *proved* concrete run. It shows the promise's "if …" part can actually happen, so the promise isn't vacuously true.
- **Why you don't read `Proofs/`:** the Lean kernel, a small, independently re-checkable program, verifies every proof. A wrong proof doesn't compile. So you only need the **statements** to say the right thing, and the **program model** to be the real program. This is the same reason you trust `rustc`'s borrow checker without reading its output.

## 0. Ten-minute summary
1. Read the **promises** (§1), each in plain English and as its Lean statement.
2. Read the **program** each promise is about (§2), using the checklist there.
3. Read the **trusted base** (§3). It is the only machinery the promises depend on.
4. **Run the checks** (§4), confirming:
   - every promise is proved, using only Lean's three standard axioms;
   - the program matches the deployed binary.
5. Read the **known gaps** (§5) before you rely on anything.

## 1. The promises (`Audit/Promises.lean`, 80 audited lines)
**What `W` means:** each promise holds for **every** behaviour of every other program (`W`), limited only by the runtime's ownership rule.

**How witnesses work:** each promise has a **witness** in `NV` (line 101). The witness is a concrete successful run that satisfies the premises, so no promise is vacuously true.

| # | Promise, in plain English | Statement |
|---|---|---|
| 1 | **Share-sum:** in every pool, live receipts' shares never sum above the pool total, after any sequence of instructions | `ShareSum` :26 (invariant `Ledger` :21, `Inv` :24) |
| 1' | **Genesis:** starting with no insurance accounts, every reachable state satisfies the ledger | `Genesis` :28 |
| 7 | **InitPool:** a new pool starts at total 0, and no receipt points at it | `InitPool` :31 |
| 2 | **Conservation:** an instruction touches only its own pool and receipt. A withdraw lowers both by the burn, and only deposit / withdraw change a pool total | `Conservation` :37 |
| 3 | **Owner-only:** a live receipt's bytes change only if its stored owner signed | `OwnerOnly` :46 |
| 4a | **No double claim:** shares drop only in a withdraw, by exactly the burn | `NoDoubleClaim` :50 |
| 4b | **Claim without exit:** with no delay, a withdraw needs no prior request | `ClaimNoExit` :92 |
| 4c | **Rent reclaimable:** a closed receipt held 0 shares, and all its lamports go to its owner | `CloseRent` :55 |
| 5 | **Delay:** with a delay set, shares drop only after unlock, by at most the pending request | `Delay` :61 |
| 6 | **Liveness:** if the starting state meets the listed facts (`WdOk` :75), the withdraw succeeds | `WdLive` :89 |
| 6' | **Exit:** request, then (after the delay) withdraw, succeeds | `Exit` :96 (premises `ReqOk` :81) |

**Named trust assumption:** `CoreAccepts` (:78), "Core accepts this exact payout call". Only the liveness promises use it.

## 2. The program (`Impl/Ins.lean`, 201 lines): what to check by hand
For each handler, confirm the code does what the promises talk about. The proofs establish the link; you are checking that the **model is the program you care about**.
- **Dispatch:** the opcodes 0..5 match the deployed program's opcodes.
- **Every handler:** the check order and error codes match the deployed program. §4.3 checks this mechanically on 220 / 229 real cases.
- **Deposit:** the minted shares formula, the first-deposit cap and the half-amount mint branch.
- **Withdraw:** the burn ≤ shares check, the delay gate, the payout formula and the payout call.
- **Close:** only a zero-share receipt is closed, and its lamports go to the stored owner.
- **Layout constants** (`POOL`, `RECPT`, offsets): they match the deployed account layout.

## 3. The trusted base (`Svm/Bytes.lean` + `Svm/Core.lean`, 110 audited lines, read once)
These files cover byte reads and writes, accounts, the handler language, `run`, and `World`.
- **`World`:** other programs, limited to the ownership rule. They cannot change data or owner of accounts they don't own, and cannot debit their lamports.
- **`Reach`:** traces, including the runtime deleting empty accounts.

**Not modelled** (trusted, validated only by differential testing):
- PDA seed derivation;
- runtime writable enforcement;
- executable flags;
- events.

**Not part of the audit:** `Svm/BytesL.lean`, `Svm/CoreL.lean` and all of `Proofs/` are proofs the kernel checks. `Svm/Checker.lean` (114 lines) is the audit tool itself: read it once, or replace it by the manual commands in §4.2.

## 4. Run the checks
**Setup, once:**
1. Install Lean's toolchain manager `elan`. It's like `rustup`: `curl https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh -sSf | sh`.
2. `lean-toolchain` pins the exact Lean version, like `rust-toolchain.toml`.
3. `lake` is Lean's `cargo`.

```bash
lake build                      # like `cargo build`: builds everything AND runs the checker (Check.lean: #audit_check)
```
**1. Expected output:** `audit_complete: proved; axioms [propext, Classical.choice, Quot.sound]`, followed by the line counts. The build **fails** if:
- `Audit/` imports `Proofs/`;
- anything `Audit/` reaches lives outside `Audit/`, `Impl/`, `Svm/` or core;
- `audit_complete` uses `sorryAx` or native code.

**2. Manual cross-check, without trusting the checker:** in any file importing `Proofs.Main`:
```lean
#check @Proofs.audit_complete        -- : Audit.AllPromises
#print axioms Proofs.audit_complete  -- propext, Classical.choice, Quot.sound only
```

**3. The program matches the deployed binary:** `abi/run_elf.py` runs the real frozen insurance ELFs in LiteSVM. `abi/gen.py` turns each outcome into a `#guard` under `Abi/`, built by `lake build`.
- **Result:** 220 / 229 cases match exactly.
- **Mismatches:** every mismatch is asserted, with its reason, in `abi/known.json`:
  - 6 need PDA seed derivation;
  - 3 fail in the real Core's token transfer.

## 5. Known gaps (read before relying on this)
- **No bytes chain in this example:** it proves the model, not the ELF bytes. In the real port, lean-svm's compiler chain carries the result to the deployed binary (#247 §3).
- **`CoreAccepts` is trusted.** PDA seeds are not modelled.
- **`Exit` does not interleave other transactions** between the request and the withdraw. `WdLive` covers any later state that meets its premises.
