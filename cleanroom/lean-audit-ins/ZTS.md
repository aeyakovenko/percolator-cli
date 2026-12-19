# ZTS log: lean-audit-ins (insurance Svm / Impl / Audit / Proofs split)

Times are commit timestamps (UTC, 2026-12-19).

- **Plan.**
  - Half 1 = Svm + Impl + fixtures + Audit + checker.
  - Half 2 = proofs + witnesses + minimality.
  - Estimates: Half 1 "about 3 h (doubled for a new framework)" was stated in my own plan before starting; it was NOT
    sent to team-lead, so it is retrospective. Half 2 "4–6 h" was sent to team-lead with checkpoint 1.
- **20:31 Half 1a.** Width-generic Svm base, five handlers at byte level, 21 `#guard` fixtures.
- **20:34 Half 1b (checkpoint 1, sent).** Audit statements and witnesses, checker; Audit/Impl = 70/170 = 0.41×, proofs
  not done.
- **20:43–20:51 Half 2a–2f.**
  - Generic read-off and frames, ledger lemmas.
  - Withdraw, deposit, request/cancel/close facts.
  - Promises 1–5, then WdLive/ClaimNoExit, then Exit.
- **20:59 Half 2g.** Witnesses (kernel `decide`), `audit_complete`, strict checker, unused Svm deleted.
- **After review.**
  - Conservation extended for ops 3–5 (shares and pool totals unchanged).
  - Reap step added to the trace.
  - Checker: rule 2 restricted to Svm/Impl/Audit and follows proofs inside definitions; minimality rooted at
    `audit_complete`; negative test run.
  - `Post.newly` deleted.
- **Measured against the estimates.** Half 1 took about 20 min (estimate 3 h); Half 2 about 25 min plus about 15 min of
  review fixes (estimate 4–6 h). The Phase 1 lessons carried over directly: two-pass decode, last-write read-off,
  `ledger_two`.
- **InitPool + fault path (team-lead, at most 2 h).**
  - Added InitPool (op 0) with System account creation (`H.create`) and the lamport rule in `OwnRule`.
  - Added the request fault outcome.
  - Audit gained `Inv`, `Genesis` and `InitPool`, plus a witness.
  - Proofs: Inv steps for every op, InitPool facts, `inv_post`/`inv_two`, the reap case.
  - ABI: 220/229 on the CPI sets (6 PDA, 3 Core) and 104/104 on the subset with the 032604b ELF.
  - LOC: Audit/Impl 80/201 = 0.40×, (Impl+Audit)/Impl = 1.40×.
