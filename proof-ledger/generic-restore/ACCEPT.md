<!-- shared text, pasted verbatim into section 3 of every B1..B6 body -->
### 3. Acceptance rule (enforced by the ledger restore)

**Update (owner, 2026-12-22): statements count, proof length does not.** People review the promises and the program; Lean checks the proofs. The line limits below, and the rule against helpers that serve one row, no longer apply. Still required: the replacement is an instance of the batch's generic theorem or follows from it, it is equal or stronger than the old statement, and no new per-row promise is added to an Audit file.

A row in this batch counts as **restored** only when its replacement is one of these:

- **(a) An instance.** The batch's generic theorem, instantiated at the row's parameters (the `instance` column of the row table).
- **(b) A thin corollary.** A corollary of that instance whose own proof is **≤ ~10 lines of glue**. Glue means:
  - unfolding the instance and choosing its parameters;
  - one `composeLiveness` / `delayedExitLiveness` / `chainTrace_preserves` / `linked_callee_joint_trace_preserves` application;
  - `decide` / `rfl` on an existing NV fixture;
  - `mp` / `mpr` of the iff;
  - a named arithmetic lemma that is stated over the program's own Impl formula and shared by ≥ 2 rows.

**(c) What proves an instance: one proof per op, never per row.** The generic is a predicate schema, so each (program, op [, arm]) needs one proof that its handler satisfies it. The `proof_source` column says where that proof comes from:
- **Declared at the pin:** the instance follows from the DSL declaration (`verify_prefix` / `Outcome`, `verify_cpi_state_distinct`, `*_selfAuth_iff`). No op-specific proof is needed.
- **Needs Core adoption of `DslPostStage` (#270), the composition theorem (aeyakovenko/lean-svm#COMPOSED), or a pin bump:** the same, once that adoption or piece lands.
- **Hand-written op (#270–#277):** **one handler-level instance proof per op** is allowed. It is shared by every row of that op, counted as per-op debt, and deleted when the op moves onto the DSL. A port changes the program bytes, so it means new program ids under the upgrade rule.

A second proof for the same op, or a proof that serves only one row, is the bespoke kind rejected below.

The rest of the rule:

- **Per-row bespoke proofs are rejected,** even when they are equal-or-stronger. That covers any new hand-written forward, frame, trace or composition proof about one op or one story. Count the glue lines of the corollary's proof; anything over ~10 lines is evidence that the generic is missing a parameter, and the fix goes into the generic, not the row.
- **The ledger restore must cite the generic.** `new_names` lists the instance or corollary (`Name@fp`), and the reason names the generic theorem (for example `restored as ExitStepIff instance (Core Op 7)`). A restore whose cited proof does not depend on the generic is reverted to WEAKER.
- **Helper rows** (`shape = helper`) close together with the consumer row they served; they get no proof of their own.
- **NV rows** (`shape = nv-witness`) restore by deciding the generic's `Enabled` on the existing fixture.
- **Pure-math rows** (`shape = math`) restore as a lemma over the program's own formula, and the read-off that uses it is cited.
- **Exception rows** (listed in the body) are the only ones allowed different content. Each needs its own sign-off before a bespoke proof lands.
- **Bespoke forward promises already on `main` are not grandfathered.** That includes the `*Settles`, `*Live`, `*Forward` and `*Iff` promises listed in section 1. They count as restorations only after they are restated as instances of the generic.
- **Equal-or-stronger still applies (#200 grading).** Use the same direction (forward where the old row was forward), exact amounts, and pre-state facts. The only premise change allowed is the per-op account-list premise in section 4, never a blanket `LocalTxSetup`.
