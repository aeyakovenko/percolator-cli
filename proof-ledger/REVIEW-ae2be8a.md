# Proof-ledger review: f9725ff..ae2be8a (bd7b648 lean-svm 81e160f + #35 silent Op 19 + #34 payout iff; d6b8f89 T22 170 B iff + NV in AllPromises; ae2be8a docs)
Static only: git show / diff / grep on read-bec5e1c and read-lean-svm; nothing built. 24 files, +1,898 / −357. The only Impl change is Core/Impl/SimpleOpsDsl.lean (Op 19, plus Op 5's `putPubkey` source).
```
BEHAVIOUR  Core ELF only (upstream pins 128,688 d43c661b -> 128,592 69f85b93: -12 insns = 2 condWrites arms x a 6-insn sol_log_64). The other 11 pins are unchanged (Reward 166d9b2d).
           Op 19: same accept set, codes, words and rent destination; it drops the `Program log: 0x0, 0x0, 0x0, 0x0, 0x0` line (-106 CU = 100 syscall + 6 insns). NO NEW ACCEPTANCE.
TOMBSTONE  Same bytes: zero every word, then u64 MAGIC_CLOSED @0, then dest += all and acc = 0. Reaped at tx end, as before; it survives only on a same-tx re-fund.
OUR CLAIM  C-270 / C-ls141 overstated it: no Core theorem ever used tombstone_last / tombstone_final_*, and lean-svm did not change (DslCloseSilent is touched only by 73db0c3, before or after the pin).
#34        Ops 9 / 25 / 21 only: SPL v1 iff (runCore) + v1-or-T22 165 / 170 B iff (token2022CpiHandler), conditional on 20+ token-account premises. Op 7 / Op 12 fee / deposits not wired.
LOC        Audit 1,783 -> 1,992 (+209), Impl 1,733 -> 1,730, Proofs 41,056 -> 42,243. 0.58x -> 0.65x is MORE audit per impl line; about 95 of the +209 restate DeclExt / VaultBookNV.
```
## 1. Behaviour (Q1)
- **Op 19 run.** `VerifiedCloseHandlerSilent.run` (DslCloseSilent.lean:61-70) is `Query.Close.run` (QueryClose.lean:26) with `tailSilent` = `Close.tail` minus `e.emit`. It keeps the same `guardedRead` specs, `distinct (0,2)` and errAlias, the same read Query, and the same `checkedAdd64`. The only read change is `condQuery` → `Impl.condQuery`: DeclExt exports a second `condQuery`, so the name had to be qualified. It is the same function.
  Words: `zeroWrites n (nil.put magicOff MAGIC_CLOSED)` = `zeroWordList n 0 ++ [(0, CLOSED)]`, which equals the old `writesSnoc clearFields` list. `Query.Close.contract` is event-free, so the `RefinesCloseSilent` model is the old `RefinesClose` model. The Verify mirror `closeProgram` (AbstractSimpleSpecs:2424) lost only `log64 0 0 0 0 0`, and both arms still close by `exact hRunClose`.
  Structural: the tombstone store now sits inside each arm (it was one snoc outside), so the market arm needs its own vector.
- **Other ops.** lean-svm 8e28b46..81e160f is +10,105 / −21 with no Compiler/ or CPI-runtime file; the −21 is the DslSplForwardBack2022 theorem split. On the Percolator side, Op 5's `Impl.putPubkey` → `DslPubkeyQuery.putPubkey` is the same `Writes` term (the expected words in `initPortfolio_effect` are untouched), so predict delta 0. Upstream's CU table changed only Op 19 (1,259 → 1,153). No CLI code consumes the Op 19 event (src/lean/events.ts has no id 0).
- **Devnet smoke** (f9725ff core = control; fresh ids; a Helius devnet funder).
  - **Step 0:** build both cores and assert 69f85b93 / 128,592 and d43c661b / 128,688. If a pin does not reproduce, stop (#257).
  - **(a) Op 19, smoke-b524fb4/simple.ts C1-C17:**
    - Closes: C1 dest = a third account; C2 dest = the authority (dup); C3 a stranger closes a drained RESOLVED market.
    - C4 close + re-fund (976 B): rent−1 → InsufficientFundsForRent; exact rent → tombstone (program-owned, MAGIC_CLOSED @0, rest 0); Op 5 on it → AccountAlreadyInitialized, Op 19 on it → 100.
    - Rejects C10-C16: 119 / 111 / 101 / 109 / IAD / IllegalOwner / NotEnoughAccountKeys / MissingRequiredSignature; C13 multi-fault.
    - **Add:** C4m, a 464 B market close + re-fund → tombstone, and Op 2 / Op 19 on it → reject (#221 / #234); dest = the Dex (program-owned, writable) → same on both; dest read-only → IAD; a plain close and then the same key → reaped (System, 0 B) on both.
    - **Expect:** identical outcomes and bytes; on the new core no `0x0 ×5` line and −106 CU on every Op 19 (portfolio 1,259 → 1,153, market about 792 → 686).
  - **(b) Compact regression:** b524fb4 kpath.ts first (the keeper's Op 4 crank via `PythAdapterPusher.push`, exact outcomes, CU delta 0). Then `regress.sh` with smoke w0 trade payouts withdraw deposits liq keeper on both, plus ee27982 payouts.ts. **Add:** Ops 9 / 25 / 21 to a 170 B T22 ATA dest on a T22 Dex → OK, exact books (the new iff's NV case). Every non-19 op: delta 0.
## 2. Op 19 promises (Q2): EQUAL
- **Audit.** In `CloseAccountAuthAndRentReturn` (AdminAndOracle:174) only `RefinesClose` → `RefinesCloseSilent` (:169) changed; both are `RefinesModel op h.model`. The rest of the statement is byte-identical: guards, `accts acc.key = none`, dest = sum, frame. The Rejects and NV promises are untouched. On the Verify side, the statements of `handleCloseAccount_spec`, `closeTail` (its `hMagic32` gives mid-tx readU32 = MAGIC_CLOSED), `op19_closeAccount_constructive` and the `IsRetiredAcct` arms are unchanged; only proofs changed.
- **Our concern.** It was resolved downstream: Core put the tombstone into `fields`. lean-svm 81e160f has no tombstone fields. Our "promises rely on them" was wrong: there were 0 uses at f9725ff, and the readback has always been Core's own `closeTail`. What was lost: `tombstone_ne` (no `MAGIC_CLOSED ≠ 0` is stated now), and the SDK tombstone lemmas no longer apply to Op 19's type. lean-svm#141's silent-plus-tombstone ask is now audit clarity, not a blocker.
## 3. #34 wiring (Q3)
- **What was added.** Each `…BooksAndAuth` for Ops 9 / 25 / 21 (BufferAndIns:193-273) gains two conjuncts:
  - `PayoutSplV1Iff` (:138), over `runCore`. P = `SplModelPred`: eval ok ∧ src / dst writable ∧ auth is a signer or the PDA ∧ amt ≤ vault ∧ dst does not overflow. It states `coreOk ↔ P`, `¬P → accts unchanged`, and `P → accts = splModel commit`.
  - `PayoutSplDyn2022Iff` (:158), the same four parts over `dispatch` under `token2022CpiHandler`, ∀ allowKyc, committing to `payoutEffHandler.model`.

  Both are forward + backward + rollback. The NV `PayoutBookAndIffNV` (:291) includes a concrete 170 B T22 ATA dest. Classic SPL: yes.
- **Qualifiers.** The premise `eval ok → Payout{V1,Dyn}Pre` assumes 20-26 token-account facts: dst state 1, dst mint, not native, 165 / 170 B, vault self-owned, PDA off-curve. A frozen or wrong-mint dest is outside the promise. The T22 iff is over one handler, not `runCoreWithCpi` under any policy. No `VaultLive` is needed (good), but the books conjunct is still classic + `VaultLive`.
- **Not wired:** Op 7 (`withdrawTransferCall`, Impl/Withdraw:65, the first user #34 named), the Op 12 liquidation fee, and deposits 6 / 8 / 24 (signer authority, not #34). #250's T22 Op 7 stays open.
## 4. lean-svm 8e28b46..81e160f (Q4): 4 commits, 29 files
- **#35:** A−. Works, −106 CU, but it is a twin of `VerifiedCloseHandler` without the tombstone (#141, F49).
- **#34:** B. v1 + T22 170 B iff, and the delegate nit is fixed (only `srcNotDelAuth`). But it is a 3,394 L renamed copy of DslSplForward* (#152).
- **#32** ImplInAudit (Core still uses the repo-local AuditChecker), **#33** DslCpiPostCheck, **#36** zeroFillWrites / whenQuery, **#37** / **#38**, **#19** DslPdaQuery, **#12** DslMatcherCpi and the cert gates: 0 Core uses.
  Core keeps its own `condQuery` (SimpleOpsDsl:66: the DeclExt one does not `rfl`-unroll) and its loop `zeroWrites` (#159).
- **DeclExt** imports three whole modules, adding 10 modules to the Core reach allowlist (#158 pattern).
- **#152-#169** were filed about 18:20-18:30Z, after 81e160f (15:43Z), so none can be addressed in range. Main has 10 post-pin commits (#139, #145-#151), unpinned.
## 5. LOC (Q5)
proof-ledger/audit-surface `strip_comments`, which reproduces 73a8384 = 1,783 / 1,733.
- Audit +209: BufferAndIns 120 → 325, AdminAndOracle 268 → 272.
- Impl −3 (SimpleOpsDsl 180 → 177). ProgImpl 1,325 is upstream's figure, not re-measured; with it, 1,992 / (1,730 + 1,325) = 0.65.
- Promises stay at 47: the iffs are conjuncts. Upstream SvmAud is 2,835 → 3,335 (+500, not re-measured), so the reached surface is about +709.
## 6. Slop (Q6; FILED.tsv / DUPS.md checked; existing issues referenced)
1. **#291 addendum.** `PayoutV1Pre` / `Payout2022Pre` / `PayoutDynPre` (Audit/BufferAndIns:62-137, 68 L) restate `SplChainPreV1SelfAuth` / `SplChainPre2022SelfAuth` / `SplChainPreDynSelfAuth payoutSplCall` (DslSplSelfAuthCall:22 / 52 / 98). DeclExt already exports them, and this file imports DeclExt. The bridges (VaultPayoutsFwd:544-623, 30 L) copy field for field. **Change:** use `SplChainPreDynSelfAuth payoutSplCall allowKyc x v pid` directly (−68 Audit, −30 Proofs).
2. **#291.** `RefinesClose` (Audit/Withdraw:57-59) is dead since bd7b648, and `RefinesCloseSilent` (AdminAndOracle:169-172) is a 4th `RefinesModel op h.model` wrapper. **Change:** delete the first and inline the second (−7).
3. **#291.** `PayoutBookAndIffNV` (A) (BufferAndIns:316-326) restates `VaultBookNV` (Withdraw:126-142) at isDeposit = false, and the iff witness needs no shared state. **Change:** `VaultBookNV … ∧ PayoutIffNV …` (−13 Audit).
4. **#295 addendum.**
   - `*_spl2022_ata170_iff` ×3 (VaultPayoutsFwd:656-728, 67 L) are `_splDyn2022_iff ∘ Or.inr`, used only by the NVs. **Change:** inline them (−67).
   - `op9` / `op25` / `op21_iff_and_t22_nv` (VaultPayoutsNV:354-598, 241 L): op25 differs from op9 in 26 of 81 lines and op21 in 32. **Change:** one generic theorem plus 3 instances (about −140).
5. **Already filed:** `closeAccount_bounded_aux` took the same edits as `closeAccount_bounded` (#298, F59). **Ask, not a claim:** is `PayoutSplV1Iff` + `payoutV1Handler` (27 L) needed next to Dyn's V1 branch? Answering it needs a tx-level `token2022CpiHandler_agree_default` (today's lemma, Token2022Cpi:511, is per invocation).
## 7. Ledger (owner's files untouched)
- No ledger.tsv row pins a changed name. replacements.tsv:283-284 pin `op19_closeAccount_constructive@9c4e92314bfc`: its statement is unchanged but its deps changed (handler type), so expect fp drift; EQUIVALENT stands.
- core-track: add a row for ae2be8a at 1,992 / 1,730.
- DSL-FIXABLE-GAPS C6 is unchanged.
## 8. Suggested comments (Q7)
> **#247, ae2be8a (static).** Op 19 on `VerifiedCloseHandlerSilent`: same accept set, words, tombstone and rent dest, without the log (−106 CU, ELF 128,592 69f85b93). The promises are equal (`RefinesCloseSilent` = the same `RefinesModel`). #34: Ops 9 / 25 / 21 now carry v1 + T22 170 B iff promises (conditional on `Payout*Pre`), but Op 7 and the Op 12 fee do not. Please wire Op 7 next (#250). Audit +209 (0.58 → 0.65×): 68 L restate `SplChainPre*SelfAuth` already exported by the DeclExt the file imports, and 13 L restate `VaultBookNV`. Dups: #291 / #295 addenda (≈ −80 Audit, −240 Proofs). `RefinesClose` is dead.

> **lean-svm#128 (correction to our #141 / #270 note).** Op 19 adopted #35 without tombstone fields by writing MAGIC_CLOSED as the last `fields` word, and Core never used `tombstone_last` / `tombstone_final_*`. So #35 was drop-in for Core; "not drop-in" was our error. The remaining #141 ask (one close: optional event + tombstone fields, `tombstone_ne` checked) is audit clarity only. #33 / #36-#38 / #19 / #12 have no Core user yet, and DeclExt pulls in 3 whole modules (#158).
