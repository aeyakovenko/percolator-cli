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
