# Proof-ledger review: f6b3d9a, 4db87ec (#169 "12/12 discharge", lean-svm 343d639→24dcb46), d272de1

Date 2026-12-15. Read-only; statements, section contexts and definitions were read, not rebuilt. The lean-svm definitions were read from a read-only scratch clone at 343d639 and 24dcb46.

```
LEDGER d272de1: 426 same, 0 changed, 0 missing-unreviewed, 334 replaced-ok, 0 replaced-WEAKER
```

## (1) Certified-ELF rows (19): STRONGER, nothing dropped

### The headline theorems

In every `TypedCertified*` headline, the only textual change is:

- `{env opts} (art : StrictElfArtifact env ``<entry> opts sz hex)` → `(art : CheckedArtifact sz hex)`;
- `CursorScratchRuntimeObligations` → `CheckedCursorRuntimeObligations`;
- `Certified*Outcome/Witness/Exec` → `Checked*`.

I checked this mechanically: after that substitution, all 19 statements are identical.

### `CheckedArtifact` (LeanSVM/Compiler/CheckedArtifact.lean:25) vs `StrictElfArtifact` (CertifiedProgramAuto.lean:30)

- **Kept:** `result`, `evidence`, `elfSha256`, `sha256_eq`, `size_eq`, `digest_eq`.
- **Replaced:** `compiled : compileEntrypointCertifiedStrict env entry opts = .ok result` and `hasEvidence` are replaced by the validator acceptances themselves: `lowerAccepted` (cursor or direct ABI lowering validator), `optAccepted`, `machineAccepted`, `insnsEq` and `imageAccepted`.
- **Why this is not weaker:**
  - `CheckedArtifact.ofStrict` turns any `StrictElfArtifact` into a `CheckedArtifact` with the same `result`.
  - `CheckedCursorRuntimeObligations.ofStrict` transports the obligations: the field set is identical, namely `cursorScratch`, `sourceCorr`, `scratch`, `access`, `frontier`, `clock`, `privSub`, `runtimeAdm`, `inputRep`.
  - The outcome definitions have identical bodies.

  So each new statement implies the old one.
- **What was lost:** only the artifact's syntactic tie to the `entry` name. The semantic link between the Lean program and the ELF was `obs.sourceCorr` before and still is.

### What #169 now discharges

Each of the 12 programs gains one extra theorem, for example `TypedCertifiedCore.lean:139`. These are Core, EwmaOracle, GovernanceModule, IncentivesModule, InsuranceModule, LimitMatcher, Matcher, OracleAdapter, OracleAmmMatcher, PercolatorVault, RewardModule and EvilMatcher. Each takes:

- `cert : FullCursorReplayCertificate`
- `SourceCorrespondenceOn RuntimeInputContract dispatch`
- `CursorRuntimeInput cert x s`
- `CursorSourceObligations`

From these, lean-svm's `fullCursorReplay_to_checkedArtifact` (StrictElfDischargeCursor.lean:230) **derives**:

- the `CheckedArtifact` (`toCheckedArtifact`, from the M6/M7a/M7c/M8/SHA replays);
- 8 of the 9 `CheckedCursorRuntimeObligations` fields: `cursorScratch`, `scratch`, `access`, `frontier`, `clock` and `privSub` (from the cursor bundle, frame and spill checks plus `CursorSourceObligations`), `runtimeAdm` (from `CursorRuntimeInput`), and `inputRep` (from the contract).

**Still assumed in Percolator:**

- the certificate itself: no concrete `FullCursorReplayCertificate` or `CheckedArtifact` value exists for any Percolator program;
- `SourceCorrespondenceOn` (the 9th field, now relativized to `RuntimeInputContract`);
- `CursorRuntimeInput`, i.e. the loader/runtime contract;
- `CursorSourceObligations` (`track`/`bump`/`acc`/`extra`).

So #169 is reduced, not closed. The byte-level certificate and the source correspondence are still hypotheses. Whether the certified index hashes match the strict-built ELFs is the coordinator's separate check.

### Hash pins

- Only `PercolatorVault`'s `expectedElfSize`/`expectedSha256Hex` changed since 1fe22d9: 5f24f1f, the post-#181 rebuild.
- The `entrypoint` "GONE" delta in 4 rows is the dropped ``<entry>`` name argument.

## (2) The other rows

- **`TypedTokenOwnerPin.{core_and_companion_spl_transfer_ownerPin, percolatorVault_insurance_reward_transfer_ownerPin, reward_settleEpoch_burn_ownerPin}`:** these were the 3 missing rows, not mode-4. **EQUIVALENT.** Each invocation-level helper gains `resolved : isSplTokenV1Inv mem inv → ∃ auth', resolveDefaultCpiInfos mem inv = some […]`; for burn this replaces the old `inv.infos = […]` premise. The premise comes from lean-svm 3f2105e, "resolve defaultCpiHandler accounts by inv.metas pubkey (Agave translate_accounts)", a more faithful runtime model. The handler-level owner pins are unchanged.
- **`TypedRewardAccountDbOpPres.{verifiedRewardDbTrace_claimQuote_liveness, _preserves_inv, _settleEpoch_liveness_wsol_sink}`:** **EQUIVALENT.** The statements are unchanged. The `SinkCpiInput` bundle gains the same `resolved` premise for the WSOL sink CPI.
- **`TypedGeneralLiveness.op7_withdraw_open_leg_stale_oracle`:** **EQUIVALENT.** It adds `hMintNeV : accKey s mint ≠ accKey s vaultPda`, which the by-pubkey account resolution requires. This always holds in a real withdrawal: the mint is an 82-byte account and the vault a 165-byte token account, so they are different accounts.
- **`TypedMode4FlipWitness.{witness_flip_q6_accepts_bothIm, witness_flip_q7_rejects_im}` (d272de1):** **EQUIVALENT.** Statement identical; the fixture memory moved to `AbstractMode4BothImModes` and was rewritten with a `tbl` word table.
- **f6b3d9a** (#172/#173 chains) is additive. Comparing fingerprints at cc0af62 vs d272de1, no other replacement target changed.

Watch item, not a regression: `resolved` / `hMintNeV` are new runtime-model premises. They are dischargeable for real transactions, but no theorem discharges them from the transaction layout. A future "resolution holds for every Agave-serialized transaction" lemma would remove them.

No regression draft.
