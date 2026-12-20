# Clean-room Lean experiments: audit-surface architecture

These are snapshots of local experiments, written clean-room. They do not read percolator-lean or lean-svm sources. Semantics come from our own percolator-antt models, the percolator-cli client, and the real deployed ELFs run in LiteSVM.

Each experiment is a standalone Lake project:
- Lean v4.37.1;
- core Lean only, with no Mathlib;
- `lake build` runs the audit checker.

| dir | what | source commit |
|---|---|---|
| [`lean-vc-clean`](lean-vc-clean) | Phase 1: guarded-arithmetic VC test (deposit / withdraw ledger steps: 2 lines each, by omega) | 7cca64b (2026-12-19T20:17Z) |
| [`lean-audit-ins`](lean-audit-ins) | **Insurance, full coverage**: Svm / Impl / Audit / Proofs + checker; 11 promises + 10 witnesses proved; real-ELF ABI 220/229; (Impl+Audit)/Impl = 1.40x | d06d36a (2026-12-19T21:37Z) |
| [`lean-audit-core`](lean-audit-core) | **Core slice** (main, final): faithful withdraw (op 7, 8 legs), RefreshLeg, bankrupt stage; withdraw-IM, header ledger, capital+lock ledger, bucket solvency on every trace; Audit/Impl ≈ 0.27x | d86b720 (2026-12-19T23:55Z) |
| [`lean-audit-core-ledger`](lean-audit-core-ledger) | Core leg-ledger branch (final): header ledger + Clean on every refresh + trade (modes 0/1) trace; trade 33/33 and refresh 43/43 byte-identical vs the real ELFs | f212cbb (2026-12-20T01:07Z) |

## Layering

The checker (`Svm/Checker.lean`) enforces it in every build:
- `Svm/` imports core only.
- `Impl/` imports `Svm/` only.
- `Audit/` imports `Impl/`, `Svm/` and `Audit/`, and never `Proofs/`.
- Everything reachable from `Audit/` lives in `Audit/`, `Impl/`, `Svm/` or core.
- `audit_complete` uses only `propext`, `Classical.choice` and `Quot.sound`.

The audit surface is `Impl/` + `Audit/` + the part of `Svm/` that `Audit/` reaches. Proof bodies are kernel-checked and not audited.

See each dir's `RESULTS.md` / `ZTS.md` for numbers, caveats and the trust list.
