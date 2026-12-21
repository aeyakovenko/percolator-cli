## [dsl] lean-svm#128 item 3: composed step (caller handler × named callee contract → one step) + two-program trace / liveness, for the aeyakovenko/percolator-lean#200 generic restore

This issue tracks the one lean-svm piece that the aeyakovenko/percolator-lean#200 generic restore needs and that has no open issue: the **forward composition theorem** of lean-svm#128 item 3 (named callee contracts / composition).

It is **inside the 12-21 DSL scope freeze**: the #128 freeze comment keeps item 3, and #138 (bound CPI to a stored-key target, open) is part of the same item.

Consumers in percolator-lean:
- **aeyakovenko/percolator-lean#B3:** cross-program composition, 144 rows.
- **aeyakovenko/percolator-lean#B4:** Op 23's matcher contract, 29 rows.
- **aeyakovenko/percolator-lean#200**, the umbrella.

### What exists at the pin `81e160f`

- `DslCpiEffect.CalleePostSpec` and `CpiEffect.calleeCall` (DslCpiEffect.lean:241): a caller can name a callee contract.
- `backward_callee_ok` (DslCpiEffect.lean:425): **backward only**, and the callee's `Post` is a *hypothesis* (`hPremise`).
- `ProgramTrace.TwoProgStep` / `linked_callee_joint_trace_preserves` (ProgramTrace.lean:842 / :866): an invariant combinator over `Star (TwoProgStep CoreStep ModStep ExtStep)`.
- `DslLiveness.composeLiveness*` / `delayedExitLiveness`: liveness over **one** program's `DslChainStep`.
- The forward SPL leaves the composition sits on: `verifiedCpiEffect_spl{,2022}_iff` (items 22 / 24) and `*_selfAuth_iff` (item 34).

### What is missing (the ask)

```lean
/-- A callee's own audited promise, packaged so a caller can cite it. -/
structure CalleeContract (ι : Type) where
  programId : Pubkey
  Enabled   : Query.Inputs ι → Prop                -- callee pre-state facts
  Eff       : Query.Inputs ι → Chain → Chain       -- callee exact commit
  iff       : ∀ …, (calleeOk ↔ Enabled x) ∧ (calleeOk → post = Eff x c) ∧ (¬ calleeOk → post.accts = c.accts)

/-- (1) Forward + backward composed step: caller handler × callee contract → one step. -/
theorem composedStep_iff
    (hA : VerifiedCpiEffectHandler (Fin n) len α β) (hEff : hA.effect = .calleeCall prog ws spec)
    (K : CalleeContract (Fin n)) (hSpec : spec.Post ⊣⊢ K)            -- the callee Post is the contract, not a hypothesis
    (link : K.programId ∈ w.linkedCalleeProgs)
    (S : PrefixWithDup n rolesA c ms sg ix pidA)                      -- caller's per-op account-list premise (no blanket LocalTxSetup)
    … :
    (okA ↔ hA.Enabled x ∧ K.Enabled (calleeInputs x (hA.writes x))) ∧
    (okA → post = K.Eff (calleeInputs …) (hA.commit x c)) ∧ (¬ okA → post.accts = c.accts)

/-- (2) Two-program liveness: DslLiveness over a Step that is caller ∪ callee ∪ slot advance ∪ external. -/
theorem twoProg_composeLiveness
    (stages : LivenessStage (TwoProgStep CallerStep CalleeStep ExtStep) …) : … ∃ trace, Claimed ∧ PayoutSpec

/-- (3) Two-program trace: linked_callee_joint_trace_preserves, with the callee step discharged by
    `CalleeContract.iff` and the caller step by `composedStep_iff`, so there is no hand-written CoreRely. -/
theorem twoProg_trace (JointInv : Chain → Prop) … : Genesis c0 → Star (TwoProgStep …) c0 cN → JointInv cN
```

Requirements:
- **Both directions.** `composedStep_iff` must be an iff, so a caller's forward exit (for example "a matured Vault receipt ⇒ Vault Op 3 succeeds and Core Op 7 pays") is an instance, not a hand proof.
- **Repeated CPI accounts.** The callee's account list may legitimately repeat an account: the designed `[vault, mint, dst, vault]` self-authority payout (item 34). The theorem must allow it through the callee contract's own roles, not exclude it with a Nodup premise.
- **Callee contracts are data.** A `CalleeContract` is built from the callee program's Audit promise (in percolator-lean: `ExitStepIff` / `OpOutcome` / `RiskGatedLegOp` instances). It replaces the hand-written memory-level contracts that the freeze comment names: percolator-lean `CoreAccepts` (aeyakovenko/percolator-lean#263), Reward `CoreClaimRewardCpi`, and `CoreRely` (aeyakovenko/percolator-lean#220 / aeyakovenko/percolator-lean#305).

### Which percolator-lean rows need it

**aeyakovenko/percolator-lean#B3 (114 instance rows).** The full list is the `proof_source` column of `https://github.com/aeyakovenko/percolator-cli/blob/master/proof-ledger/generic-restore/B3-rows.tsv`.

| group | rows | composition |
|---|---|---|
| `B3.vlt-wd` | 24 | Vault Op 3 / 9 × Core Op 7 |
| `B3.ins-trace` | 22 | two-program trace: insurance pool share ledger ∧ pool cash = Core market insurance / buffer |
| `B3.ins-chain` | 12 | two-program liveness: Insurance request → wait → Core cranks → withdraw |
| `B3.vlt-trace` | 12 | two-program trace: vault receipt ledger, others' receipts framed |
| `B3.vlt-chain` | 11 | two-program liveness: Vault request → wait → Core Op 10 → Vault Op 3 / 9 |
| `B3.ins-dep` | 8 | Insurance Op 1 × Core Op 8 / 24 |
| `B3.vlt-dep` | 8 | Vault Op 2 × Core Op 6 |
| `B3.vlt-amm` | 6 | Vault Op 7 / 8 × OracleAmm exit control |
| `B3.ins-wd` | 5 | Insurance Op 2 × Core Op 9 / 25 |
| `B3.rw-core` | 3 | Reward Start / Claim × Core Op 21 |
| `B3.vlt-takeover` | 3 | Vault takeover × Core Op 12 mode 1 |

**aeyakovenko/percolator-lean#B4 (29 Op 23 rows).** Core Op 23 × the matcher's quote contract, which replaces the decorative `MatcherAssumption`.

### Done when
- [ ] `composedStep_iff` (both directions), `twoProg_composeLiveness` and `twoProg_trace` land, with a test instantiating a caller handler against a callee contract built from a callee's own iff.
- [ ] A repeated-account callee list (self-authority payout) is covered by a test.
- [ ] percolator-lean can state Vault Op 3 × Core Op 7 as one `composedStep_iff` instance with no Core code in the caller's audit closure.
