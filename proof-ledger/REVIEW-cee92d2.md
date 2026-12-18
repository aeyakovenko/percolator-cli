# Proof-ledger review: 1618a1f → cee92d2 (lean-svm 21c4b19 → cc4cd05)

Date: 2026-12-18. This review is read-only. It used `git show` / `git diff` in `/home/ubuntu/build-tree/read-bec5e1c`
(origin/main = cee92d2) and `/home/ubuntu/build-tree/lean-svm`. Nothing was built. Commit and doc text was treated as
untrusted; every claim below was checked against the source.

Commit: cee92d2 "Prove the signed vault payout through the surviving classic SPL destination".

```
before (origin/main=1618a1f pins): 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER
after  (origin/main=cee92d2):      21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER
```

**Result.**

- **No row moved, and no WEAKER row is restored.** The 7 vault exit WEAKER rows have refreshed residuals (§2).
- **Nothing from 1618a1f item (c) is discharged.**
  - `called` is **reduced**: the vault side of the signed call is now proved. Nested Core success is still assumed,
    now as `Admitted`.
  - `fits` / `safe` are **renamed** to `ExitGate` and are still assumed.
  - `MarketChecks` is still a premise, discharged only for idle portfolios.
- **New theorem:** `PromiseVaultPayFwd.linked_withdraw` (:864). It runs from the serialized transaction through the
  source-level `PercolatorVault.dispatch` to `executeChainTxnWithLinkedCpi` commit, and concludes an **exact** classic
  SPL credit of `quote` to the destination. It is not ELF-level, and it holds only under the conditions in §1.
- **Regression in style against the insurance twin.** The vault theorem assumes `site.cpiHandler = runtime` and
  `pid ∈ site.linkedCalleeProgs` on the existential site state. Insurance derives both from `CfgEq`; this is the
  `Registered.installed` class that b238c4d removed for insurance.
- **Verify LOC is 41,936 (+543); 40K is a soft cap.** Savings estimates (§3):
  - one shared SPL-credit lemma with the insurance/buffer path: about 37–48 LOC;
  - all cheap sharing: about 83–94 LOC;
  - with a generic signed-CPI forward lemma: about 145–185 LOC.

## Scope

- **Program source:** no change outside `Percolator/Verify`. `TypedCertifiedIndex.lean` is unchanged, so no ELF
  size/digest pin moved.
- **Verify diff:**
  - `PromiseVaultPayFwd.lean` +279/−6;
  - `TypedVaultCpiForward.lean` +268 (new);
  - `PromiseMasterIndex.lean` +2.
- **lean-svm 21c4b19 → cc4cd05:** one fast-forward commit. It is **additive only**: `CpiTrail.lean` (+204, new) and
  `Verify.lean` (+1 import). It defines `afterInfos`, `pairs` and `Walk`, plus `interleave` and `Walk.run`. No existing
  definition changed, so `commitTx`, `AgaveExternalIxStep` and `TransferFunds` are untouched.
- **Forbidden constructs:** no added line, in Percolator or the full lean-svm `21c4b19..cc4cd05` diff, contains `sorry`, `axiom`, `admit`,
  `native_decide`, `implemented_by` or `unsafe`.
- **Docs** (PROOFS §7.5, INVARIANTS, README) describe the vault credit as conditional: "under the linked call, margin
  and account checks". No unconditional payout claim was added; the full PROOFS §7.5 paragraph was read.
  - It lists caller privileges and PDA, the installed linked runtime, funding, nested success, writeback, the
    fits/gate condition, and a writable, 165-byte, owner- and length-retaining, funded slot 3.
  - It also states that the proof "does not identify its beneficiary". That is accurate: nothing ties slot 3 to the
    receipt owner.
  - `MarketChecks` is described in the preceding bullet, not in this paragraph.
- **`Debited` gains `rest`** (:334): bytes past the receipt slot are unchanged. This makes `dust_burn` (:601) strictly
  stronger. It is needed to walk the market trail after the debit.

## 1. Item (c) premises at cee92d2 (`Percolator/Verify/PromiseVaultPayFwd.lean` unless noted)

| 1618a1f premise | Status at cee92d2 | Where |
|---|---|---|
| `called` (signed Core transfer succeeds) | **Reduced, not discharged.** `TypedVaultCpiForward.transfer` (TVCF:227) and `paying_transfer` (:733) prove staging, the read-only trail walk (`Debited.walk` / `trail`), PDA signer seeds and marshalling (`CpiInvokeSpec` / `CpiForwardSpec`). The nested call's success is the premise `Admitted` (TVCF:202, used at :849). Its body is the same 5 clauses as insurance `CoreReady.callee` (`PromiseInsBufWithdrawFwd.lean:446`): `cpiHandler … = (0, prop)`, data lengths, committed writeback, and the allocation bound. | :849 |
| `fits` / `safe` | **Renamed, still assumed.** `ExitGate` (:836) = `capital + lockedMm < 2^64 ∧ (totalIm = 0 ∨ totalIm ≤ (capital+locked)/5)` on the **post-CPI** state. Only `ExitGate post →` gives dispatch success and the committed result (:853). `AtCore.finish` (:630) is unchanged. On an idle portfolio both conjuncts are plausibly derivable (the old `CoreVaultCpiPremises` had `imZero` / `lockedZero`), but they are not derived. | :836, :853 |
| `MarketChecks` idle-only | **Unchanged.** It is a premise of `linked_withdraw` (:866), and still discharged only by `Ready.idleChecks` (:209) / `idle_reaches_core` (:623). No idle corollary of `linked_withdraw` was added. | :866 |

**New undischarged premises of `linked_withdraw` / `Paid` (:844–:875):**

- **On the existential site state `site` (after the debit, before the call). None of them meet the §1 rule of
  REVIEW-1618a1f.**
  - **`accounts site`** = `TypedVaultCpiForward.Accounts` (TVCF:212):
    - `mems`, `caller`, `distinct`, `slots`, `writable`;
    - `pid` (callerProgramId length), `key`, `pda`, `curve`;
    - `base : cpiBaselineMem = none`.

    `mems` and `key` look derivable from `Ready` (insurance derives the analog via `callHeaders`). `pid` and `base`
    look derivable through the frame. This mirrors the fields of insurance `CoreReady`.
  - **`site.cpiHandler = runtime` and `pubkeyToBytes pid ∈ site.linkedCalleeProgs`** (:846). **Derivable but not
    derived.** Insurance `AtCore` carries `CfgEq s t` (`PromiseInsBufWithdrawFwd.lean:295`), and insurance
    `linked_withdraw` gets the handler from `config.1`. Vault `AtCore` (:537) has no `CfgEq`. This re-introduces, for
    the vault, the premise class that b238c4d discharged for insurance (`Registered.installed`).
    **Evidence:** `paying_reaches_core` (:615) obtains `stage_forward`'s `CfgEq s t` component and discards it (the
    `-` in `⟨t, tr, tf, -, table, invoke⟩`; `stage_forward`, `PromiseInsBufWithdrawFwd.lean:202–204`).
  - **`Registered pid reg fb caller stack`** (:847). Same as insurance (registry, not-Token-2022, stack policy).
- **On the staged state:** **`CalleeFunds staged.mem inv`** (:849), the vault analog of `FundedSite`.
  **`Admitted site staged call`** (:849) is the nested Core success.
- **On the pre-state (entry-checkable, acceptable):**
  - `limit : markets ≤ MAX_LEGS` (:867). `Ready.format` gives it only when `im0 ≠ 0`, so it is an extra premise for
    idle portfolios.
  - `op = 3` (:868);
  - `classic` token program (:869). **Token-2022 is excluded.**
  - `WritableSlot b dest` and `size = 165` (:870).
  - `pos : quote > 0` (:867) is a case split; `dust_burn` covers `= 0`.
- **On `post`:** three destination survival facts (:872–874): lamports ≠ 0, the owner is unchanged, and the data
  length is unchanged. These are the same as insurance.

**Level and conclusion.**

- **Level:**
  - **Start:** `serializeTxWithLinkedCpi c ms sg ix progId runtime linked`.
  - **Dispatch:** `PercolatorVault.dispatch`, via `TypedCertifiedPercolatorVault.dispatch_eq_of_opcode`, the Lean source
    dispatcher.
  - **Commit:** `executeChainTxnWithLinkedCpi`.

  It is transaction/entrypoint-level, **not ELF-certified**, and not chained to the request and wait. Insurance's
  `delayed_settlement` does that chaining; vault `Ready.mature` is a premise on the serialized state.
- **Conclusion:** `∃ acct, finish.accts (b.key dest) = some acct ∧ acct.lamports ≠ 0 ∧
  (b.acct dest).splAmount.toNat + quote.toNat = acct.splAmount.toNat`.
  - This is **exactly the payout**. `quote = pay` is the smaller of the live and queued pro-rata amounts.
  - The pre-commit form (:852), `splBalance staged + pay = splBalance post`, holds even before the gate.
- **Not concluded at commit:**
  - the share/receipt debit (`Debited` holds only at `site`);
  - the vault-portfolio capital debit in Core;
  - the DEX vault SPL debit. The old `WithdrawPost` had `dexVault − payout`.

  Insurance `Settlement` also concludes the market debit (`MarketEffect`); the vault theorem has no analog.

## 2. Ledger

- **No fingerprint moved.** The 37 rows re-verdicted at 1618a1f still check clean.
- The 7 vault exit WEAKER rows were checked:
  - `certified_percolatorVault_withdraw_delayed_exists`
  - `vault_withdraw_delayed_flat_dispatch`
  - `vault_withdraw_delayed_dispatch_general`
  - `TypedEntrypointDispatch.vault_withdraw_delayed_exists`
  - `handleWithdrawVault_delayed_exists`
  - `handleWithdrawVault_end_to_end`
  - `vault_withdraw_dispatch_end_to_end`
- **Restorable: none.**
  - **Basis for all 7:** under the ledger rule, site-state premises (`Accounts`, handler/linked fields, `CalleeFunds`),
    an assumed nested success (`Admitted`) and post-commit survival facts keep a row WEAKER.
    `certified_percolatorVault_withdraw_delayed_exists` is also ELF-level, and `linked_withdraw` is not.
  - **Old statements compared directly:** only `handleWithdrawVault_end_to_end` / `vault_withdraw_dispatch_end_to_end`.
    The other five rest on the basis above.
  - The deleted `handleWithdrawVault_end_to_end` (`AbstractVaultCpiEndToEnd.lean:141` at ca1d7ab~1) took only
    entry-state `EndToEndVaultHyps`, including `CoreVaultCpiPremises`: flat portfolio, `imZero`, `lockedZero`, SPL
    account facts. It **derived** Core success (`core_discharges_CoreVaultWithdrawPaymentContract`) and concluded the
    handler result plus the shares/pending/receipt debit and the dest +payout / dexVault −payout.
  - cee92d2 assumes Core success (`Admitted`) and the gate (`ExitGate`), and adds site-state premises.
  - **Gained:** the credit now survives `commitTx` (reaping), and the market trail is general (the old proof was flat).
  - **Not gained:** the debits listed in §1 are not concluded at commit.
- **Residual text refreshed** on the 7 rows (`make_replacements.py`, section `1618a1f..cee92d2`); the verdict stays
  WEAKER. Regenerated `replacements.tsv` at cee92d2: only the pin sha and these 7 reasons changed.
- **Insurance/buffer rows (10):** untouched by this commit.

## 3. Slop and LOC (+543 → 41,936)

**Drivers:**

- `TypedVaultCpiForward` +268:
  - `traverse` / `stageTrail` (~70): new, for the trailing read-only market list;
  - `prepare` (~65), `fits` (~15), `signer` (~15), `transfer` (~35);
  - `Admitted` / `Accounts` (~25).
- `PromiseVaultPayFwd` +273:
  - `Debited.rest` threading (+6);
  - trail/header lemmas (`later`, `header`, `walk`, `space`, `indices`, `trail`, `key`, ~85);
  - `paying_transfer` (~20);
  - `paid_change` (~57);
  - `ExitGate` / `Paid` (~20);
  - `linked_withdraw` (~50).

The trail walk (`traverse`, `stageTrail`, `Debited.walk` / `trail` / `header`) is genuinely new: insurance has no
trailing accounts. The rest largely re-proves the b238c4d / 1618a1f insurance path (`PromiseInsBufWithdrawFwd`,
`TypedInsCpiForward`).

| Duplication | Vault | Insurance | Shared lemma | Est. saving |
|---|---|---|---|---|
| Classic SPL credit from `CpiForwardSpec` (token-key readback, `writable_view` at slot 3, `dst` membership, size ≥ 72, `linked_core_credit`, amount rewrite) | `paid_change` :769–825 (57) | credit half of `paid_change` :569–589 (~21) | `linked_classic_credit` (spec, index, classic, size) | 25–30 |
| Commit of the dest credit (`slot_info` size 165, `record`, `before` via `rest` / `record_before` + `wire.above`, `commitEffect` on `VaultTokenFields`) | `linked_withdraw` tail :882–909 (~20) | `tokenLength` :631 (8) + dest branch (~20) | `dest_commit` | 12–18 |
| Nested-success predicate | `Admitted` TVCF:202 (9) | `CoreReady.callee` :446 (12), `cpiWithdrawInsurance_exists.callee` TypedInsCpiForward (~12) | one `NestedOk call s u` | ~20 |
| Caller-account bundle | `Accounts` TVCF:212 (12) | `CoreReady` fields :435–445 (10) + 9 args of `cpiWithdrawInsurance_exists` | one `CallerAccounts views` | ~10 |
| `seq_ok`, `l64` | TVCF:38, inside `prepare` | `TypedInsCpiForward.lean:146`, inside `cpiWithdrawInsurance_exists` | move to lean-svm `CheckedDispatch` | ~6 |
| `Paid` vs `Settlement` (∃ site, AtCore ∧ (premises → ∃ post, dispatch ok ∧ survival → committed effect)) | :844 (11) | :641 (25) | the #226 item 3 `ExitInput` / settlement scaffold | ~10 |
| Signed 7-account Core CPI forward (stageWord → seeds → afterSeeds → of_slices → of_*_forward → table `l64` rewrite) | `prepare` + `signer` + `fits` + `transfer` (~130) | `cpiWithdrawInsurance_exists` (~110) | generic forward lemma parametric in the seed writer and an optional trail | 60–90 |

- **One shared SPL-credit lemma** (the credit row plus the commit row, i.e. `linked_classic_credit` + `dest_commit`)
  removes about **37–48 LOC**. This is the direct answer to "one shared lemma with `PromiseInsBufWithdrawFwd`".
- **All six non-generic rows** remove about **83–94 LOC**.
- **Adding the generic signed-CPI forward lemma** brings the total to about **145–185 LOC** across the vault and
  insurance files. Part of that saving lands in the existing insurance files, so it is not all a reduction of cee92d2's
  +543.
- **Coupled fix:** carrying `CfgEq` in vault `AtCore`, as insurance does, would remove two site premises and let
  `linked_withdraw` share the insurance proof of the handler/linked fields.
- **#226:**
  - Item 3 (`ExitInput`) is still not started. `Paid` is a third bespoke settlement shape, after insurance
    `Settlement` and `delayed_settlement`.
  - Item 2 (generic certified wrappers) is still not started.

## 4. Open items

- **Vault `Admitted` / `CalleeFunds` / `ExitGate`.** These are the remaining distance to restoring the 7 vault rows.
  The old proof derived Core success from entry-state facts for flat portfolios, so a flat/idle instance is known to
  be provable.
- **`site.cpiHandler = runtime` / `linkedCalleeProgs` membership** (:846). These are a cheap discharge via `CfgEq`.
- **Commit-level debits are missing:** shares/receipt, Core capital, and the DEX vault.
- **No ELF-level or request→wait→settle chaining for the vault.** Insurance has `delayed_settlement`.
