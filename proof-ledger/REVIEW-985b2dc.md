# Review ac2fe22..985b2dc (#339 part 1: matcher witnesses run the bytes)
Static reading of the full diff (2 Lean files, +345 / -87). No program, `.so`, lean-svm pin or Audit change. Strict build result: see the #339 comment.
**Verdict: part 2 of #339's change list is done. Part 1 is not, and #339 correctly stays open.**
- **Before:** the 3 `RawOutcome` witnesses took `hTcb : MatcherFrontendTcb` (0 instances) and evaluated only the Lean `entrypoint`.
- **Now:** no `hTcb`. `decide +kernel` runs `machineRun` on the certified instruction array (420 / 170 / 40 steps), and `rawOutcome_of_run` (RawRun.lean) carries that to the literal `.text` bytes. `matcher_elf_empty_ix_bytes_run` also runs `rawMachineRun` directly on the bytes.
- **Statement changes, read against ac2fe22:**
  - Both rejects now end in the pre-state `s` instead of the Lean `entrypoint`'s post-state. That says directly that account memory is unchanged.
  - The accept ends in `withWindow s`: pre-state memory everywhere except the 144-byte quote window, which equals the Lean result. The old form equated all account memory with the Lean post-state. The new form does not say that the Lean post-state also leaves the rest unchanged, but nothing depends on that: no other file uses these theorems.
  - Each witness adds the Lean `entrypoint` return code as a conjunct.
- **Not circular:** the window check compares the machine run with the Lean result byte by byte (`quoteRun_window`), and the readback numbers (42, 1_005_000, 300, magic) are stated separately.
- **Still open:** `matcher_elf_refines` (:546) still takes `MatcherFrontendTcb` (`sourceCorrespondence`, `boundaryAddrs`). So the bytes are proved right on 3 concrete inputs, not on all inputs. #340 (lift the promises) and #341 (certify the deployed matcher) are unaffected.
- **Ledger:** 0 pins or rows touch these names; counts carried forward unchecked by script: 18 / 0 / 0 / 212 / 530.
