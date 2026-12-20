# ZTS: Core slice in clean-room Lean (lean-audit-core), fail-fast experiment (12-19)

Goal: does the audit-surface approach (Svm / Impl / Audit / Proofs, checker) survive Core? Key risk: non-linear arithmetic
(PnL = qty x price, margin = notional x rate, mulDiv rounding). KILL: any promise step > ~30 lines, or Audit/Impl > 2x.
Sources (clean room): percolator-antt Core model (perc-showcase src/Core*.antt), percolator-cli src/lean/constants.ts layouts.

- 12-19 setup: Svm/ + checker copied from lean-audit-ins (snapshot), Lean v4.37.1.
- Impl/Core.lean: deposit (1), oracle update (4), withdraw collateral (7), liquidate (12), trade with matcher (23, open from
  flat) at byte level, real Dex / Market / Portfolio offsets, simplified economics (one leg, linear PnL at the mark).
  Impl/Fixtures.lean: 13 behaviour #guards pass (liquidation numbers as hand-computed).
- 12-19 CHECKPOINT (all green: `lake build`, audit_complete proved, axioms [propext, Classical.choice, Quot.sound], no sorry):
  - Audit/Core.lean promises (a) books: Dex vault balance >= total capital + total insurance on EVERY trace (other programs
    included) + per-instruction exact books equation; (b) withdraw keeps IM at a fresh mark (and MM when mm <= im);
    (c) liquidation only below MM at a fresh mark, leg closed; (d) owner-only (owner signed / LP via its matcher ctx /
    liquidated below MM); (e) fresh non-zero mark for trade + liquidate, trade price within maxMoveBps and recorded, oracle
    only by its authority within the clamp. Witnesses (Proofs/Witness.lean, kernel decide): one per promise.
  - LOC (checker): Impl 187 (handlers; + 58 fixtures), Audit 49, Svm reachable from Audit 103, Proofs 721.
    Audit/Impl = 0.26; (Impl+Audit)/Impl = 1.26; with the reachable Svm (187+49+103)/187 = 1.81.
  - Proof lines per handler: withdraw 97, liquidate 101, trade 130, deposit ~55, oracle ~65; shared Arith 79, Run 70, Main 61,
    Witness 63. Per-promise blocks (Wd / Lq / Tr): check extraction 21 / 23 / 31, effects read 16 / 5 / 5, margin 4, books
    exact 10 / 19 / 11, owner-only 14 / 16 / 26, books preserved 14 / 20 / 22, clamp (Tr) 11. Max promise block 26 < 30.
  - NON-LINEAR: products enter only through the handlers' own u64 checks (mdFits), so `omega` treats them as atoms and the
    leg read (PnL, notional, requirement) is linear given the checks (mod elimination). Genuinely non-linear steps: 3, each
    1-2 lines from core Nat lemmas: req_mono (IM >= MM: Nat.mul_le_mul_left + Nat.div_le_div_right), and the clamp's lower
    product bounded by the upper one (Nat.mul_le_mul_left) in oracle and trade. No bv_decide / grind / mulDiv library needed.
  - Real cost drivers: Decidable-instance friction (Prop-`if` audit defs vs rewriting: restructured gainOf into gainL over
    the raw fields), and simp decoding of long check lists (trade timed out at 2 min until checks were extracted with
    `of_decide_eq_true`: 9.6 s).
  - CAVEATS: simplified economics (one leg, linear PnL at the mark, floor rounding, open-from-flat trades, no K-index / ADL /
    funding / raw basis / 8-leg portfolios, matcher quote read from its ctx rather than a CPI); (c)'s "book not worse" is the
    exact capital<->insurance transfer + books balance, not system solvency (sum of equities, the truly non-linear promise);
    (a) is at the Dex-total level, not sum(portfolio capital) = totalCapital (a linear ShareSum-style ledger, not done).
- 12-19 ~21:25Z (about 1h05 in; build green, audit_complete = CorePromises (all W p) ∧ MarginBuffer ∧ NV, axioms core-only):
  - NON-LINEAR, MEASURED (Proofs/NonLin.lean, 13 shapes our AnTT Core proofs use, from CloseFwd / CoreRed / CoreRefresh /
    PnlStep / PnlInv: md-le, md-lt, fl-le, fl-add, ri-res, mod-self, dust-room, nt-le, mul-shift, floor-room, ceil-room,
    md-u64; all proved in Lean core, 0.24 s): what closes them: core Nat lemmas (Nat.mul_le_mul_*, Nat.div_le_div_right,
    Nat.div_le_of_le_mul, Nat.div_lt_iff_lt_mul, Nat.le_div_iff_mul_le) for 8, 1-2 lines each; `grind` (core: ring
    normalization + linear arithmetic, NOT monotonicity of products) for 4 once the one product inequality is given as a
    hint or the variables are re-parametrized (r = u+v+t, a = a'+1), 1-5 lines each. `grind` alone fails on all 13; `omega`
    cannot normalize products; `bv_decide` does not apply (Nat, not fixed-width). Max 7 lines (floor-room).
  - A PROMISE THAT IS NOT A RESTATED CHECK: (f) MarginBuffer (Audit): a long covering IM at p1 still covers MM at a lower p2
    when the move's PnL + 2 fits the IM - MM gap at p1. Proof 38 lines (Proofs/Buffer.lean: fl_split 6, fl_add2 4,
    long_move 17 (3 price cases, floors of split products), margin_buffer 8). Witness nv_buf (50 long at 100, fall to 96).
  - Plain-reading metric: per-handler promise theorems 97 / 101 / 130 (wd / lq / tr), deposit ~55, oracle ~65;
    Proofs / Impl = 760 / 187 = 4.1x; Audit / Impl = 61 / 187 = 0.33 (NV now in Audit); (Impl + Audit) / Impl = 1.33.
    The owner-only and books-preserved blocks repeat per handler (14-26 lines x 5): one generic lemma would remove most.
  - NOT FAITHFUL HANDLERS: shipped op 7 compares the cached F_im with cap - amt + F_lockedMm (per-leg freshness), its
    accounts differ, entry @200 is LegOff.entryK, and deposit is a cash op (6/8/24 route to coreCash): this is a toy with
    Core's offsets, Impl 187 vs ~2400 model lines for the same ops.
- 12-19 21:32Z generic frame lemmas (untouched / changed_in / books_of in Run): owner-only + books-preserved per handler now 6-14 lines; Proofs 805 -> 751 (Wd 85, Lq 80, Tr 108, Misc 104, Run 87).
- 12-19 21:40Z CACHE ANALYSIS (from our AnTT model, CoreLiq.legMktFresh / CoreOps.wcPost / CoreRefresh.syncN): shipped op 7
  does NOT trust a stale cache: per active leg it requires entryK == the side's K, "oracle posted this slot => leg refreshed
  after the post" (postOr), and cachedMm / cachedIm == expM(rawB, oi, raw, CURRENT mark, mm / im bps, minMm) (ceil-ceil
  margin with the ADL dust and the floor). So a faithful (b) needs NO non-linear cross-instruction invariant; it needs
  (i) the per-leg expM decode inside op 7 (ceil divisions: the shapes of Proofs/NonLin), and (ii) a LINEAR header ledger
  F_im = sum of the legs' cachedIm (and F_mm, lockedMm), kept by every op that writes legs (refresh, trade, liquidate,
  clear, claim): a ShareSum-kind trace invariant over 8 legs. That ledger, not arithmetic, is the remaining Core risk.
- 12-19 21:50Z (1) FAITHFUL op 7 (dispatched; the toy withdraw kept as a handler-level comparison, WithdrawSafeToy):
  Impl op 7 = 58 lines (wcPre + legChecks x8 with legMktFresh rl=true: inTrail, owner, size, magic, bankrupt, entryK = K,
  postOr, expMOk / cachedMm / cachedIm = expM at the CURRENT mark + wcPost + coreDebit + vault-signed TransferChecked).
  Svm +10 (ceil mulDiv, reads of the account a key value names, inTrail). 6 behaviour #guards pass (incl. stale refresh,
  stale cachedIm, oracle posted this slot without postOr).
  Audit +18: Core's expM over the leg's market (effN / mreqN / dustN / margN / expMN), legReq, imReq, HeaderLedger
  (sum over open legs of cachedIm <= totalIm), WithdrawSafe7: HeaderLedger -> after op 7 the open legs' IM at the current
  marks <= capital + lock.
  RESULT: (b) SURVIVES THE CACHE given the header ledger. Proof 223 lines (Proofs/W7): expM decode 70 in 5 lemmas (eff 13,
  mreq 12, dust 20, marg 15, expM 8: the ceilings are linear given the handler's own mdcFits checks), leg_im 28,
  w7_safe 62 (check extraction ~20, per-leg block ~32, the sum over 8 legs 4), w7_prom (books / owner-only / books
  preserved) 50. HeaderLedger is a PREMISE: it is the trace invariant the leg-writing ops (refresh, trade, liquidate,
  clear, claim; only toy versions here) must keep; not proved.
  Checker (FAITHFUL op 7 + toy rest): Impl 245 (+89 fixtures), Audit 79, Svm reachable 113, Proofs 977.
- 12-19 22:10Z (3a) THE CAPITAL LEDGER on every trace (Audit +4: CapLedger = per Dex, the capitals of any nodup list of
  its portfolios sum to <= totalCapital; CapTrace). Proved for all five handlers (FAITHFUL op 7 + toy rest) and other
  programs. Cost: generic 115 lines (Proofs/Cap: sum_split, sub_sum_le, inter_le via List.perm_ext_iff_of_nodup,
  cap_step, low80 / shape_kept frame, cap_of), per handler +8 (oracle) / +25 (deposit) / +22 (op 7) / +46 (liquidate,
  both directions of the capital<->insurance move) / +37 (trade, two portfolios), cap_other + trace +30. Linear: no
  non-linear step. Proofs 977 -> 1255; Audit 82.
- 12-19 22:08Z (3b) SOLVENCY around the (toy) liquidation, measured (Audit +11: claim / owes / slack / LiqSlack, and
  SolvencyBreaks):
  - LiqSlack PROVED (lq_slack, 79 lines: check extraction ~25, values read ~25, the other portfolios framed ~15, the
    sums ~10, plus a 6-line sum_erase): over any nodup list of portfolios containing the liquidated one, the slack
    vault balance + losses - (capital + gains) at the mark moves by exactly +fee when the liquidated equity covers
    loss + fee, and by (equity - loss) otherwise. Linear given the handler's fits checks; no non-linear step.
  - WHERE IT BREAKS, as a theorem (breaks: SolvencyBreaks, kernel-decided): A long 50 at 100 (capital 6e8), B short 50 at
    100 (capital 1e9), vault = total capital, mark 85: slack 0 before, -1.5e8 after liquidating A. The toy's bankrupt
    branch moves A's capital to insurance but nothing covers the shortfall owed to B. Real Core covers it with ADL (the
    K-index haircut of the winning side), the bad-debt buffer and insurance fronting (CoreRefresh settleVG /
    writeOffShortfall, CoreLiq): none in the slice. Cost to close: port those stages (CoreRefresh ~780 model lines) and
    re-prove LiqSlack with "shortfall <= buffer + ADL haircut"; the decode shapes are the measured ones.
  Checker (FAITHFUL op 7 + toy rest): Impl 245 (+94 fixtures), Audit 93, Svm reachable 113, Proofs 1355. Full build ~3.5 min.
- 12-19 22:30Z MERGE of lean-vc's leg-ledger (fe67296: Impl/Refresh = RefreshLeg op 10 over all 8 slots FAITHFUL, 197 lines;
  Audit/Ledger = LegLedger: header mm / im / lockedMm = sum of the legs' cachedMm / cachedIm / lockedMm, 11 lines;
  Proofs/LegLedger = the ledger over refresh + other programs, 232 lines) into master (db532cb), then:
  - Impl/All.coreAll = refresh (op 10) + `core` (7 lines); Audit/All: LedgerTraceAll, WithdrawSafeTrace, AuditAll2 (10).
  - Proofs/All (166 lines): ledger_of (a handler that never writes a portfolio's 27 ledger fields keeps the ledger; the
    misses decided by `decide`), per handler 11-18 lines (deposit, oracle, op 7, liquidate, trade), ledger_all (EVERY
    trace of the whole slice + other programs), header_of (LegLedger => op 7's HeaderLedger), withdraw_trace:
    (b) FAITHFUL op 7 with the ledger DISCHARGED: from a ledger-balanced state, after any trace, a passing withdrawal
    leaves the open legs' IM at the current marks within capital + lock.
  - Checker: Impl 543 = handlers 449 (Core 245: op 7 FAITHFUL + 4 TOY; Refresh 197 FAITHFUL; All 7) + fixtures 94;
    Audit 114; Svm reachable 113; Proofs 1759 (LegLedger 232 by lean-vc). Audit/Impl(handlers) = 0.25. Build ~2.7 min.
  - SCOPE: the `core` promises (books, capital ledger, owner-only, oracle, LiqSlack) are over `core`; refresh is NOT yet
    covered by them (it moves capital, insurance, realizedPool and permissionlessly rewrites portfolios).
- 12-19 22:40Z (2) SYSTEM SOLVENCY, in progress (19307ed + merge of lean-vc's e3acb62: ledger witness, split rf_step):
  - Audit/All +12: SystemSolvent (every Dex: vault >= capital + insurance + residual + bad-debt buffer: Core's design,
    where a winner is paid only out of the realized pool or fronted insurance), SolvencyTrace over coreAll2, BankruptNV.
  - Impl/Bankrupt (FAITHFUL STAGE settleVG ab = true / writeOffShortfall on lean-vc's Rf values, as op 112, 40 lines):
    loss burns posPnl, free capital, lock; bc = min(shortfall, buffer); capital debited + bc repay fronting first, the rest
    to the realized pool; the shortfall beyond the buffer is written off. Fixture: shortfall 4e8 over buffer 1e8 (3e8
    written off): Dex buckets 2.1e9 before and after, exactly as hand-computed.
  - Proved: solvency kept by the 5 `core` handlers (Proofs/Solv 155 lines, 12-18 per handler + solv_of / miss_at),
    by the bankrupt settle in EVERY branch incl. shortfall > buffer (Proofs/Bk 120: bucket sum exact; lowE2 frame for
    the header lockedMm write at @16), by other programs; witness bk_nv (Proofs/BkWitness). solv_trace_of: SolvencyTrace
    given RefreshLeg's solvency step: requested from lean-vc as rf_books (refresh keeps vault, C + I + R, buffer).
  - THE TOY BREAK RESOLVED: SolvencyBreaks counted unrealized gains as liabilities; Core never pays them beyond the pool,
    so the faithful liability is the Dex's buckets and the bankrupt settle keeps them covered for ANY shortfall.
- 12-19 23:05Z (2) BUCKET SOLVENCY on every trace (header-level); haircut + LiqSlack-bankrupt NOT done (RefreshLeg step
  written by me; lean-vc is on trade):
  - Proofs/RfSolv (153 lines): rf_conserve (96 lines, the LARGEST STEP: check extraction 12, input bounds 20, stage A
    loser capital -> fronting repay + residual 10 via split + grind, stage B winner paid from the pool or fronted by
    insurance 40 hand case split; grind failed on stage B), rf_lowE2 (decide), rf_solv (45: vault @88 and buffer @128
    missed, @96/@104/@112 kept in sum on settle and rewritten as-is on the probe), solv_trace := solv_trace_of rf_solv.
  - Audit/All: AuditAll3 := AuditAll2 ∧ (∀ W p, SolvencyTrace W p) ∧ BankruptNV ∧ LedgerNV; audit_complete : AuditAll3,
    axioms [propext, Classical.choice, Quot.sound].
  - Checker: Impl 606 = handlers 492 (Core 245: op 7 FAITHFUL + 4 TOY; Refresh 197 FAITHFUL; Bankrupt 43 FAITHFUL STAGE;
    All 7) + fixtures 114; Audit 121; Svm reachable 113; Proofs 2244. Audit/Impl(handlers) = 0.25.
  - (2) totals vs the leg-ledger merge (db532cb): Impl handlers +43, fixtures +20, Audit +7, Proofs +485 = mine 457
    (Solv 129, Bk 122, BkWitness 25, SolvTrace 25, RfSolv 153, Final +3) + lean-vc 28 (LegLedgerNV 32, LegLedger -4).
  - KILL SIGNAL CROSSED: rf_conserve 96 and rf_solv 45 lines vs ~30 (bk_solv ~60, lq_slack 79 earlier).
  - SystemSolvent bounds Dex HEADER fields only: it means users are covered only with the capital ledger
    (sum of portfolio cap <= @96), and CapTrace is over `core`, not refresh / settleB; refresh's lockedMm rebalance
    moves lock -> cap, so the ledger over refresh needs sum (cap + lockedMm) <= @96 (CapLedger counts cap only).
  - No refresh witness that moves the Dex buckets (repay / fronting): rf_conserve's guarded branches are not shown
    reachable; BankruptNV covers op 112 only.
  - NOT DONE / SCOPE: the K-index ADL haircut is not ported: under the bucket solvency (winners are paid only from
    the realized pool or fronted insurance) solvency holds for ANY shortfall, so "shortfall <= buffer + haircut" is not
    needed for it, and LiqSlack was not re-proved for the bankrupt branch. Liquidate (op 12) is still the toy; the
    bankrupt settle is a standalone op 112 stage, not wired into liquidation. The `core` promises (books, capital ledger,
    owner-only, oracle) still don't cover refresh / settleB.
- 12-19 23:30Z team-lead rulings: ACCEPT bucket solvency ("the program never owes more than it holds", labelled so in
  Audit/All); haircut + LiqSlack-bankrupt DEFERRED (a separate winner-haircut promise); step signal recorded as CROSSED.
  ONE generic helper `payout` (10 lines, Nat-level, wrapping u64 as eval computes it, cases + omega) for the
  poolPays / fronts / fr split: stage B 40 -> 13 lines; rf_conserve 96 -> 59 (stage A 10 via split + grind).
  Proofs 2244 -> 2215.
- 12-19 23:50Z (a) REFRESH WITNESS: Impl/FixturesR (21: REPAY loss 1e9 -> capital 2e9 -> 1.1e9, insurance 0 -> 4e8,
  residual 0 -> 5e8; FRONT gain 1e9 vs pool 3e8 -> capital 1e9 -> 2e9, insurance 1e9 -> 3e8, residual 3e8 -> 0; both
  #guard-ed exactly as hand-computed), Audit/All RefreshNV (+5), Proofs/RfWitness (37, ~25 s kernel): both settles pass
  every check, keep SystemSolvent, and move insurance up / down; rf_conserve's repay and fronting branches reachable.
  audit_complete : AuditAll3 (+ RefreshNV). Checker: Impl 627 (fixtures 135), Audit 126, Proofs 2253.
- 12-20 00:40Z (b) CAPITAL + LOCK LEDGER ("users are covered") on every trace of coreAll2: Audit CapLockLedger (Σ portfolio
  cap + lockedMm <= Dex totalCapital), CapLockTrace, CapLockNV (+8). Proofs: CapG / capg_step / capg_of / capg_other
  generic in the weight (Cap +46, Main -15, cap_other = capg_other capOf); capB_of gives both ledgers for the 5 `core`
  handlers (call sites: 3 one-token edits each); Proofs/CapLock (223): rf_capl (82, the LARGEST STEP: loss / realized
  gain / rebalance, hand case split), rf_capL 39, bk_capL 41, capL_012 24, capL_trace; Proofs/CapLockWitness (47, kernel
  ~100 s): the REPAY fixture's refresh on a ledger-holding state (cap 1e9 -> 5e7, lock 0 -> 5e7, totalCapital 2e9 -> 1.1e9).
  audit_complete : AuditAll3 = AuditAll2 ∧ SolvencyTrace ∧ CapLockTrace ∧ BankruptNV ∧ LedgerNV ∧ RefreshNV ∧ CapLockNV,
  axioms [propext, Classical.choice, Quot.sound]. Full build ~2 min incremental.

## FINAL (12-20, PAUSED by the owner: the clean room is an EXAMPLE for the percolator-lean port design)
- Checker: Impl 627 = handlers 492 (Core 245: op 7 FAITHFUL + deposit / oracle / liquidate / trade-23 TOY; Refresh 197
  FAITHFUL (lean-vc); Bankrupt 43 FAITHFUL STAGE; All 7) + fixtures 135; Audit 131; Svm reachable 113; Proofs 2556.
  Audit / Impl(handlers) = 0.27 (kill line 2x): PASS on the audit-surface metric.
- Proved over every trace: books / capital ledger / owner-only / oracle / LiqSlack (core); header leg ledger
  (core + refresh); op 7 keeps IM at current marks with the ledger discharged; SYSTEM SOLVENCY = bucket solvency
  ("the program never owes more than it holds") with refresh + bankrupt settle; capital + lock ledger with refresh +
  bankrupt settle. Witnesses for each, incl. refresh repay / fronting and the bankrupt write-off.
- Step signal ~30 lines: CROSSED (recorded, not reinterpreted): rf_capl 82, bk_solv ~60, rf_conserve 59 (stage B
  40 -> 13 with one generic `payout` helper), rf_solv 45, lq_slack 79.
- OPEN: (1) winner-haircut promise (K-index ADL) and LiqSlack-bankrupt: DEFERRED, separate user promise;
  (2) liquidate (op 12) is TOY, op 112 a standalone stage not wired into liquidation; (3) lean-vc's faithful trade
  (op 11, branch leg-ledger 96a22ed: ledger + Clean over refresh + trade, ABI refresh 43/43 vs frozen ELFs) NOT
  merged; Clean / LL to move into Audit/Ledger, then coreAll3 (op 11 in the dispatch, promises restated over it);
  (4) the `core` promises (books, owner-only, oracle) don't cover refresh / settleB; (5) deposit / oracle /
  liquidate are toys, no ABI difftest for them.
