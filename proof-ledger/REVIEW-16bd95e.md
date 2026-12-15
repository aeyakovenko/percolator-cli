# Proof-ledger review: 16bd95e (#171 Tower Collapse #10, TypedGov* / TypedIncApplyGov*)

Date 2026-12-15. Read-only; statements and section contexts were read, not rebuilt.

```
LEDGER 16bd95e: 447 same, 0 changed, 0 missing-unreviewed, 307 replaced-ok, 6 replaced-WEAKER
```

The 6 rows are #184 (957c179, already filed) plus the 5 governance rows below.

## What 16bd95e removed

- **Deleted files (19):**
  - `TypedGovSafetyTrace`, `TypedGovSafetyWitness`, `TypedGovPropAuthTrace`;
  - `TypedGovPropAuthStep{A,A2,A3,B1..B4}`;
  - `TypedGovVaultStep{A2..A6,C1..C3}`;
  - `TypedGovIncApply{Commit,Pack}`, `TypedIncApplyGovPre`.
- **Added files:** `AbstractGovToInc{Defs,Pack,Exec,ApplyWitness}`. These keep the definitions `CompiledGovStep`, `CompiledGovTrace`, `GovPropLive`, `PropFinalizeWitness` and `propRecord`.
- **Search for replacements.** I searched every theorem at 16bd95e by content: `CompiledGovTrace`, `liveEscrowAmt`+`splTokenAmount`, `EscrowTrace`, `.passed`, `PropFinalizeWitness`, `GovernanceModule.dispatch`. The only theorem that still takes a compiled governance trace is the concrete fixture `AbstractGovToIncApplyWitness.gov_finalize_to_incentives_apply_witness`.

## Verdicts

| 1fe22d9 row (#154/#155 headline) | what it proved | nearest at 16bd95e | verdict |
|---|---|---|---|
| `compiled_gov_trace_escrow_solvency` (TypedGovSafetyTrace.lean:240) | Along every compiled `GovernanceModule.dispatch` trace from `GovGenesis`: for any set of escrow keys, Σ `liveEscrowAmt` ≤ the vault's SPL amount, and each escrow ≤ vault | `TypedGovernanceSpecs.gov_escrow_solvency_trace`: the same bound, but over the Nat model `EscrowTrace vault ledger` only | **LOST** (model-only) |
| `compiled_gov_trace_projects_to_escrowTrace` (:187) | A compiled trace yields `GovRealmLive ∧ EscrowTrace (vault SPL amount) (pubkeyLedger cfg c)`. This was the bridge from bytes to the solvency model | none | **LOST** |
| `compiled_gov_trace_proposal_passed_authorized` (TypedGovPropAuthTrace.lean:94) | A live, non-veto proposal with `passed = 1` at any trace-reachable state has a `PropFinalizeWitness`: a real compiled finalize with the strict-majority and window checks | single transaction: `gov_dispatch_finalizeProposal_exists` (existence) and `gov_finalize_requires_strict_majority_and_window` (single step); trace level: only the concrete witness | **LOST** at trace level |
| `compiled_gov_trace_veto_is_terminal` (:111) | A vetoed proposal (`passed = 2`) stays live and vetoed, with a frozen payload, along any later compiled trace | none (`incentives_applyGov_rejects_vetoed` is a single step on the incentives side) | **LOST** |
| `compiled_gov_dispatch_owner_only_decrease_or_close` (TypedGovSafetyTrace.lean:253) | One compiled step without the owner's signature leaves the escrow's data, unlock slot **and `liveEscrowAmt`** unchanged | `TypedGovDispatchStep.gov_dispatch_non_owner_preserves_escrow_data`: unchanged since 1fe22d9 and with fewer premises, but concludes only data and unlock slot | **WEAKER** (drops the `liveEscrowAmt` conjunct; `liveEscrowAmt` also reads the account owner field) |

## Story macros

The 9 `story_theorem` texts are byte-identical between 1fe22d9 and 16bd95e: the 8 `story_gov_*` / `story_incentives_*` plus `gov_51pct_bounded_to_future_emissions_and_locked_stake`. All 27 component theorems they conjoin are SAME, statement and transitive definitions included.

Caveat: `story_gov_voter_cannot_lose_tokens` and `gov_51pct_…` conjoin `gov_escrow_solvency_trace`, which is the Nat-model theorem. Their compiled meaning came from `compiled_gov_trace_projects_to_escrowTrace`, which is now gone.

## Draft issue (not filed)

**Title:** [proof regression] Governance: escrow solvency, proposal authorization and veto finality no longer proven over compiled GovernanceModule traces (16bd95e)

**User flow.** Voters lock governance tokens in `VoteEscrow`s (GovernanceModule Op 1) while other users lock, vote, unlock, finalize, veto and close proposals. A voter expects three things from any such history:

- the vault always holds enough SPL to repay every escrow;
- a proposal marked passed really passed a strict-majority finalize;
- a vetoed proposal can never become applicable.

**What was proven at 1fe22d9.** All of these quantify over `CompiledGovTrace cfg c0 c` from `GovGenesis`, i.e. real `GovernanceModule.dispatch` runs on serialized transactions:

- `TypedGovSafetyTrace.compiled_gov_trace_escrow_solvency` (TypedGovSafetyTrace.lean:240): Σ `liveEscrowAmt` over any key set ≤ the vault's SPL amount.
- `compiled_gov_trace_projects_to_escrowTrace` (:187): compiled trace ⇒ `EscrowTrace` over the vault's SPL amount.
- `TypedGovPropAuthTrace.compiled_gov_trace_proposal_passed_authorized` (:94): `passed = 1` ⇒ `PropFinalizeWitness`.
- `compiled_gov_trace_veto_is_terminal` (:111): `passed = 2` is preserved along any later trace, with the payload frozen.
- `compiled_gov_dispatch_owner_only_decrease_or_close` (:253): without the owner's signature, a step leaves the escrow data, unlock slot and live amount unchanged.

**What remains at 16bd95e.**

- 16bd95e deleted all five (refs = 0). `CompiledGovTrace`, `GovGenesis` and `PropFinalizeWitness` are still defined in AbstractGovToIncDefs.lean.
- The only theorem over a compiled governance trace is the concrete fixture `AbstractGovToIncApplyWitness.gov_finalize_to_incentives_apply_witness`.
- Escrow solvency survives only as the Nat model `TypedGovernanceSpecs.gov_escrow_solvency_trace` over `EscrowTrace`, with no compiled projection. Proposal authorization survives only for a single finalize transaction.
- The single-step owner-only frame survives as `TypedGovDispatchStep.gov_dispatch_non_owner_preserves_escrow_data`, without the `liveEscrowAmt` conjunct.

**Consequence.** At the ELF level, nothing proves any longer that, across real multi-user governance histories:

- the governance vault stays solvent for all escrows;
- `passed = 1` implies an authorized strict-majority finalize;
- a veto is final.

The `story_gov_voter_cannot_lose_tokens` and `gov_51pct_…` stories now rest on a model theorem with no compiled bridge. This is the same pattern as #184: a general compiled theorem replaced by a fixture.

**Close by.** Restore the four theorems over `CompiledGovTrace` from `GovGenesis`/`GovPropGenesis`: solvency, projection to `EscrowTrace`, passed ⇒ `PropFinalizeWitness`, and veto terminal. Either keep the old statements or prove equivalents over the AbstractGovToInc step relation together with a compiled refinement for every GovernanceModule opcode. Add the `liveEscrowAmt` conjunct (or an owner-field frame) to `gov_dispatch_non_owner_preserves_escrow_data`.
