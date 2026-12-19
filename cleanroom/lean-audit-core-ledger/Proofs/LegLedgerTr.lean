import Proofs.LegLedger
import Impl.Tr11
/-! THE HEADER LEDGER over Trade (op 11, modes 0 / 1): every stage keeps it. Trade's leg allocation needs the ledger
strengthened: an inactive slot carries no margins or lock (`Clean`). -/
namespace Proofs
open Svm Impl Audit V C

set_option maxRecDepth 20000

attribute [local irreducible] Svm.rd Svm.mulDiv

/-- an inactive leg slot carries no margins and no lock -/
def Clean (p : Key) (db : Db) : Prop := ∀ k, isPflA p (db k) → ∀ j < 8, rd (db k).data (144 + 104 * j) 1 = 0 →
  rd (db k).data (144 + 104 * j + 72) 8 = 0 ∧ rd (db k).data (144 + 104 * j + 80) 8 = 0 ∧ rd (db k).data (144 + 104 * j + 96) 8 = 0
def LL (p : Key) (db : Db) : Prop := LegLedger p db ∧ Clean p db

/-- the ledger of one portfolio account -/
def LA (a : Acct) : Prop :=
  (u64At a 96 = legSum a 72 ∧ u64At a 104 = legSum a 80 ∧ u64At a 16 = legSum a 96) ∧
  ∀ j < 8, rd a.data (144 + 104 * j) 1 = 0 →
    rd a.data (144 + 104 * j + 72) 8 = 0 ∧ rd a.data (144 + 104 * j + 80) 8 = 0 ∧ rd a.data (144 + 104 * j + 96) 8 = 0

theorem LL_iff {p : Key} {db : Db} : LL p db ↔ ∀ k, isPflA p (db k) → LA (db k) :=
  ⟨fun ⟨L, C⟩ k hk => ⟨L k hk, C k hk⟩, fun h => ⟨fun k hk => (h k hk).1, fun k hk => (h k hk).2⟩⟩

/-- the fields the ledger and the portfolio test read -/
def FP : List (Nat × Nat) := [(0, 4), (16, 8), (96, 8), (104, 8)] ++
  (List.range 8).flatMap fun j => [(144 + 104 * j, 1), (144 + 104 * j + 72, 8), (144 + 104 * j + 80, 8), (144 + 104 * j + 96, 8)]

theorem fp_leg {j : Nat} (hj : j < 8) : (144 + 104 * j, 1) ∈ FP ∧ (144 + 104 * j + 72, 8) ∈ FP ∧
    (144 + 104 * j + 80, 8) ∈ FP ∧ (144 + 104 * j + 96, 8) ∈ FP := by
  simp only [FP, List.mem_append, List.mem_flatMap, List.mem_range, List.mem_cons, List.mem_nil_iff]
  exact ⟨.inr ⟨j, hj, by simp⟩, .inr ⟨j, hj, by simp⟩, .inr ⟨j, hj, by simp⟩, .inr ⟨j, hj, by simp⟩⟩

theorem legSum_congr {a b : Acct} (o : Nat) (h : ∀ j < 8, rd a.data (144 + 104 * j + o) 8 = rd b.data (144 + 104 * j + o) 8) :
    legSum a o = legSum b o := by
  unfold legSum; congr 1; exact List.map_congr_left fun j hj => h j (List.mem_range.1 hj)

theorem LA_congr {a b : Acct} (h : ∀ f ∈ FP, rd a.data f.1 f.2 = rd b.data f.1 f.2) (L : LA a) : LA b := by
  obtain ⟨⟨l1, l2, l3⟩, c⟩ := L
  have hl := fun j (hj : j < 8) => fp_leg hj
  refine ⟨⟨?_, ?_, ?_⟩, fun j hj h0 => ?_⟩
  · rw [u64At, ← h (96, 8) (by simp [FP]), ← u64At, l1]; exact legSum_congr 72 fun j hj => h _ (hl j hj).2.1
  · rw [u64At, ← h (104, 8) (by simp [FP]), ← u64At, l2]; exact legSum_congr 80 fun j hj => h _ (hl j hj).2.2.1
  · rw [u64At, ← h (16, 8) (by simp [FP]), ← u64At, l3]; exact legSum_congr 96 fun j hj => h _ (hl j hj).2.2.2
  · rw [← h _ (hl j hj).1] at h0
    obtain ⟨e1, e2, e3⟩ := c j hj h0
    exact ⟨(h _ (hl j hj).2.1).symm.trans e1, (h _ (hl j hj).2.2.1).symm.trans e2, (h _ (hl j hj).2.2.2).symm.trans e3⟩

/-- no write of the effects touches the footprint of account index `i` -/
def missAll (i : Nat) (es : List E) : Bool := FP.all fun f => match lk i f.1 f.2 es with | .miss => true | _ => false
theorem missAll_spec {i : Nat} {es : List E} (h : missAll i es = true) : ∀ f ∈ FP, lk i f.1 f.2 es = .miss := by
  intro f hf; have := List.all_eq_true.1 h f hf; split at this <;> simp_all

theorem run_eff {Wd : World} {h : H} {ix : Ix} {db post : Db} (r : run Wd h ix db = .ok post) (hc : h.cpi = none) :
    Ok ix db h.checks ∧ post = applyE ix db h.effs db := ⟨(post_of_run r).1, (post_of_run r).2.2 hc⟩

/-- a stage whose writes miss every portfolio footprint (or land on accounts that are not portfolios) keeps the ledger -/
theorem neutral {Wd : World} {h : H} {ix : Ix} {db post : Db} (S : List Nat) (r : run Wd h ix db = .ok post) (hc : h.cpi = none)
    (hidx : ∀ e ∈ h.effs, e.idx ∈ S) (hk : ∀ i ∈ S, ∀ j ∈ S, i ≠ j → ix.key i ≠ ix.key j)
    (hm : ∀ i ∈ S, (db (ix.key i)).data.size ≠ 976 ∨ missAll i h.effs = true) : LL ix.prog db → LL ix.prog post := by
  obtain ⟨-, rfl⟩ := run_eff r hc
  intro L; rw [LL_iff] at L ⊢; intro k hP
  by_cases e : ∃ i ∈ S, ix.key i = k
  · obtain ⟨i, hi, rfl⟩ := e
    have hs : (db (ix.key i)).data.size = 976 := (applyE_size _ _ _ _ _).symm.trans hP.2.1
    have hm' := missAll_spec ((hm i hi).resolve_left (by omega))
    have K := keysOkS ix h.effs S hidx hk i hi
    have R := fun f hf => rd_miss ix db i f.1 f.2 h.effs db K (hm' f hf)
    have pre : isPflA ix.prog (db (ix.key i)) :=
      ⟨(applyE_owner _ _ _ _ _).symm.trans hP.1, hs, (R (0, 4) (by simp [FP])).symm.trans hP.2.2⟩
    exact LA_congr (fun f hf => (R f hf).symm) (L _ pre)
  · have fr := frameS ix db h.effs S hidx k fun i hi he => e ⟨i, hi, he⟩
    rw [fr] at hP ⊢; exact L k hP

theorem run_keep {Wd : World} {h : H} {ix : Ix} {db post : Db} (r : run Wd h ix db = .ok post) (hc : h.cpi = none) (k : Key) :
    (post k).owner = (db k).owner ∧ (post k).data.size = (db k).data.size := by
  obtain ⟨-, rfl⟩ := run_eff r hc; exact ⟨applyE_owner _ _ _ _ _, applyE_size _ _ _ _ _⟩

section kern
open Impl.Rf (legIdx sel leg mmN imN keep opn eff marg marg0 legOff)

abbrev K3 (ix : Ix) : Prop := ∀ i ∈ [0, 1, 2], ∀ j ∈ [0, 1, 2], i ≠ j → ix.key i ≠ ix.key j

/-- no slot found: every selected read is 0 and no slot is selected -/
theorem none_leg {ix : Ix} {db : Db} (hn : eval ix db legIdx = 8) (o w : Nat) : eval ix db (leg o w) = 0 := by
  simp only [leg, range8, List.foldr, eval, evalC, sel, hn, beq_iff_eq]; simp
theorem none_sel {ix : Ix} {db : Db} (hn : eval ix db legIdx = 8) {j : Nat} (hj : j < 8) : evalC ix db (sel j) = false := by
  simp [sel, evalC, eval, hn]; omega
theorem idx_le {ix : Ix} {db : Db} : eval ix db legIdx ≤ 8 := by
  simp only [legIdx, range8, List.foldr, eval]; repeat' split
  all_goals omega
/-- the found slot is active -/
theorem idx_active {ix : Ix} {db : Db} {n : Nat} (hn : eval ix db legIdx = n) (h8 : n < 8) :
    rd (db (ix.key 2)).data (legOff n 0) 1 ≠ 0 := by
  simp only [legIdx, range8, List.foldr, eval, Rf.match_, evalC, Impl.ne, beq_iff_eq, Bool.and_eq_true, Bool.not_eq_true',
    beq_eq_false_iff_ne] at hn
  repeat' split at hn
  all_goals first | omega | (subst hn; simp_all [legOff])

/-- a leg field after a stage that writes the found slot only -/
theorem sel_rd {ix : Ix} {db : Db} {es : List E} (hidx : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hk : K3 ix)
    (hs : (db (ix.key 2)).data.size = 976) (o w : Nat) (ho : o + w ≤ 104) (v : V)
    (hlk : ∀ j < 8, lk 2 (legOff j o) w es = .hit (V.ite (sel j) v (fld 2 (legOff j o) w))) (j : Nat) (hj : j < 8) :
    rd (applyE ix db es db (ix.key 2)).data (legOff j o) w =
      if eval ix db legIdx = j then eval ix db v % 256 ^ w else rd (db (ix.key 2)).data (legOff j o) w := by
  have K := keysOkS ix es [0, 1, 2] hidx hk 2 (by simp)
  rw [rd_hit _ _ 2 (legOff j o) w _ _ _ K (hlk j hj) (by simp only [legOff]; omega)]
  have hr := rd_lt w (db (ix.key 2)).data (legOff j o)
  simp only [eval, evalC, sel, beq_iff_eq]
  by_cases e : eval ix db legIdx = j <;> simp [e, Nat.mod_eq_of_lt hr]

theorem hdr_rd {ix : Ix} {db : Db} {es : List E} (hidx : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hk : K3 ix)
    (hs : (db (ix.key 2)).data.size = 976) (o : Nat) (v : V) (hlk : lk 2 o 8 es = .hit v) (ho : o + 8 ≤ 976) :
    rd (applyE ix db es db (ix.key 2)).data o 8 = eval ix db v % W64 := by
  rw [rd_hit _ _ 2 o 8 _ _ _ (keysOkS ix es [0, 1, 2] hidx hk 2 (by simp)) hlk (by omega)]

theorem miss_rd {ix : Ix} {db : Db} {es : List E} (hidx : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hk : K3 ix) (o w : Nat)
    (hlk : lk 2 o w es = .miss) : rd (applyE ix db es db (ix.key 2)).data o w = rd (db (ix.key 2)).data o w :=
  rd_miss _ _ 2 o w _ _ (keysOkS ix es [0, 1, 2] hidx hk 2 (by simp)) hlk

/-- no slot found: every slot keeps its field -/
theorem none_sum {ix : Ix} {db : Db} {es : List E} (hidx : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hk : K3 ix)
    (hs : (db (ix.key 2)).data.size = 976) (o : Nat) (ho : o ≤ 96) (v : V)
    (hlk : ∀ j < 8, lk 2 (legOff j o) 8 es = .hit (V.ite (sel j) v (fld 2 (legOff j o) 8))) (hn : eval ix db legIdx = 8) :
    rsum (applyE ix db es db (ix.key 2)) o = rsum (db (ix.key 2)) o := by
  have R := sel_rd hidx hk hs o 8 (by omega) v hlk
  simp only [rsum]; congr 1; exact List.map_congr_left fun j hj => by
    have h := R j (List.mem_range.1 hj); rw [hn, if_neg (by have := List.mem_range.1 hj; omega)] at h; simpa [legOff] using h

theorem keep_none {ix : Ix} {db : Db} (hn : eval ix db legIdx = 8) (o H : Nat) :
    eval ix db (keep H (leg o 8)) = rd (db (ix.key 2)).data H 8 := by
  have e0 := none_leg hn o 8
  have c : evalC ix db (le (leg o 8) (u64 2 H)) = true := by simp [evalC, e0]
  simp only [keep, ev_ite, c, if_true]
  rw [ev_sub (by rw [e0]; omega) (ev_u64 ix db 2 H), e0]; simp [eval, u64]

/-- the lock header field over the found slot: header `hv`, slot `lv`, moving by the same amount -/
theorem lock_ledger {ix : Ix} {db : Db} {es : List E} (hidx : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hk : K3 ix)
    (hs : (db (ix.key 2)).data.size = 976) (lv hv : V)
    (hlk : ∀ j < 8, lk 2 (legOff j 96) 8 es = .hit (V.ite (sel j) lv (fld 2 (legOff j 96) 8))) (hlkH : lk 2 16 8 es = .hit hv)
    (step : ∀ a, eval ix db (leg 96 8) = a → a ≤ rd (db (ix.key 2)).data 16 8 →
      eval ix db hv + a = rd (db (ix.key 2)).data 16 8 + eval ix db lv ∧ eval ix db hv < W64 ∧ eval ix db lv < W64)
    (hz : eval ix db legIdx = 8 → eval ix db lv = 0)
    (Ll : rd (db (ix.key 2)).data 16 8 = rsum (db (ix.key 2)) 96) :
    rd (applyE ix db es db (ix.key 2)).data 16 8 = rsum (applyE ix db es db (ix.key 2)) 96 := by
  have R := sel_rd hidx hk hs 96 8 (by decide) _ hlk
  have Hd := hdr_rd hidx hk hs 16 hv hlkH (by decide)
  rcases Nat.lt_or_ge (eval ix db legIdx) 8 with h8 | h8
  · generalize hn : eval ix db legIdx = n at h8 R
    have el := ev_leg hn h8 96 8
    have hsl := slot_le (fun j => rd (db (ix.key 2)).data (legOff j 96) 8) n h8
    simp only [legOff, rsum] at R el hsl Ll ⊢
    have LS := step _ el (by omega)
    refine ledger_field (fun j => rd (db (ix.key 2)).data (144 + 104 * j + 96) 8) _ n (eval ix db lv % W64) _ _ h8
      (fun j hj => R j hj) Ll ?_
    rw [Hd, mod_small LS.2.1, mod_small LS.2.2]; exact LS.1
  · have hn : eval ix db legIdx = 8 := by have := @idx_le ix db; omega
    have LS := step 0 (none_leg hn 96 8) (Nat.zero_le _)
    have ef : eval ix db hv = rd (db (ix.key 2)).data 16 8 := by have := LS.1; rw [hz hn] at this; omega
    rw [Hd, mod_small LS.2.1, ef, Ll, none_sum hidx hk hs 96 (by decide) _ hlk hn]

/-- a margin header field re-cached over the found slot: header `keep + nv`, slot `nv` -/
theorem marg_step {ix : Ix} {db : Db} {es : List E} (hidx : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hk : K3 ix)
    (hs : (db (ix.key 2)).data.size = 976) (o H : Nat) (nv : V) (ho : o ≤ 96) (hH : H + 8 ≤ 976)
    (hlk : ∀ j < 8, lk 2 (legOff j o) 8 es = .hit (V.ite (sel j) nv (fld 2 (legOff j o) 8)))
    (hlkH : lk 2 H 8 es = .hit (.add (keep H (leg o 8)) nv)) (hc : eval ix db (keep H (leg o 8)) + eval ix db nv < W64)
    (hz : eval ix db legIdx = 8 → eval ix db nv = 0)
    (L : rd (db (ix.key 2)).data H 8 = rsum (db (ix.key 2)) o) :
    rd (applyE ix db es db (ix.key 2)).data H 8 = rsum (applyE ix db es db (ix.key 2)) o := by
  have R := sel_rd hidx hk hs o 8 (by omega) nv hlk
  have Hd := hdr_rd hidx hk hs H _ hlkH hH
  rcases Nat.lt_or_ge (eval ix db legIdx) 8 with h8 | h8
  · generalize hn : eval ix db legIdx = n at h8 R
    have el := ev_leg hn h8 o 8
    have hsl := slot_le (fun j => rd (db (ix.key 2)).data (legOff j o) 8) n h8
    simp only [legOff, rsum] at R el hsl L ⊢
    have hle : eval ix db (leg o 8) ≤ eval ix db (u64 2 H) := by rw [el]; show _ ≤ rd _ H 8; omega
    have hkp : eval ix db (keep H (leg o 8)) = rd (db (ix.key 2)).data H 8 - rd (db (ix.key 2)).data (144 + 104 * n + o) 8 := by
      simp only [keep, ev_ite]
      rw [if_pos (show evalC ix db (le (leg o 8) (u64 2 H)) = true from decide_eq_true hle), ev_sub hle (rd8 _ _), el]; rfl
    have := hc; rw [hkp] at this
    refine ledger_field (fun j => rd (db (ix.key 2)).data (144 + 104 * j + o) 8) _ n (eval ix db nv % W64) _ _ h8
      (fun j hj => R j hj) L ?_
    rw [Hd, ev_add hc, hkp, mod_small (by omega), mod_small (by omega)]; omega
  · have hn : eval ix db legIdx = 8 := by have := @idx_le ix db; omega
    rw [Hd, ev_add hc, hz hn, keep_none hn, Nat.add_zero, mod_small (rd8 _ _), L, none_sum hidx hk hs o ho nv hlk hn]

/-- no slot found: no margin -/
theorem none_marg {ix : Ix} {db : Db} (hn : eval ix db legIdx = 8) : eval ix db mmN = 0 ∧ eval ix db imN = 0 := by
  have ho : evalC ix db opn = false := by simp [opn, Rf.side, evalC, Impl.ne, eval, none_leg hn]
  have he : eval ix db eff = 0 := by simp [eff, eval, ho]
  constructor <;> simp [mmN, imN, marg, marg0, eval, evalC, ho, he]

/-- a kernel stage (accounts dex, mkt, pfl) keeps the ledger when it keeps the portfolio's -/
theorem kern_LL {ix : Ix} {db : Db} {es : List E} (hidx : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hk : K3 ix)
    (s0 : (db (ix.key 0)).data.size ≠ 976) (s1 : (db (ix.key 1)).data.size ≠ 976) (hm : lk 2 0 4 es = .miss)
    (h2 : (db (ix.key 2)).data.size = 976 → LA (db (ix.key 2)) → LA (applyE ix db es db (ix.key 2))) :
    LL ix.prog db → LL ix.prog (applyE ix db es db) := by
  intro L; rw [LL_iff] at L ⊢; intro k hP
  by_cases e2 : k = ix.key 2
  · subst e2
    have hs := (applyE_size _ _ _ _ _).symm.trans hP.2.1
    exact h2 hs (L _ ⟨(applyE_owner _ _ _ _ _).symm.trans hP.1, hs, (miss_rd hidx hk 0 4 hm).symm.trans hP.2.2⟩)
  · have n0 : k ≠ ix.key 0 := fun e => by subst e; have := hP.2.1; rw [applyE_size] at this; exact s0 this
    have n1 : k ≠ ix.key 1 := fun e => by subst e; have := hP.2.1; rw [applyE_size] at this; exact s1 this
    rw [frameS ix db es [0, 1, 2] hidx k fun i hi => by
      simp at hi; rcases hi with rfl | rfl | rfl <;> first | exact Ne.symm n0 | exact Ne.symm n1 | exact Ne.symm e2] at hP ⊢
    exact L k hP

/-- Clean after a stage that keeps every active byte and changes only the found slot -/
theorem clean_keep {ix : Ix} {db : Db} {es : List E} (hidx : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hk : K3 ix)
    (hs : (db (ix.key 2)).data.size = 976)
    (ha : ∀ j < 8, lk 2 (legOff j 0) 1 es = .miss)
    (hf : ∀ j < 8, eval ix db legIdx ≠ j → ∀ o ∈ [72, 80, 96],
      rd (applyE ix db es db (ix.key 2)).data (legOff j o) 8 = rd (db (ix.key 2)).data (legOff j o) 8)
    (C : ∀ j < 8, rd (db (ix.key 2)).data (144 + 104 * j) 1 = 0 →
      rd (db (ix.key 2)).data (144 + 104 * j + 72) 8 = 0 ∧ rd (db (ix.key 2)).data (144 + 104 * j + 80) 8 = 0 ∧
      rd (db (ix.key 2)).data (144 + 104 * j + 96) 8 = 0) :
    ∀ j < 8, rd (applyE ix db es db (ix.key 2)).data (144 + 104 * j) 1 = 0 →
      rd (applyE ix db es db (ix.key 2)).data (144 + 104 * j + 72) 8 = 0 ∧
      rd (applyE ix db es db (ix.key 2)).data (144 + 104 * j + 80) 8 = 0 ∧
      rd (applyE ix db es db (ix.key 2)).data (144 + 104 * j + 96) 8 = 0 := by
  intro j hj h0
  have a0 := miss_rd (db := db) hidx hk _ _ (ha j hj); simp only [legOff, Nat.add_zero] at a0
  rw [a0] at h0
  have hne : eval ix db legIdx ≠ j := fun e => idx_active e hj (by simpa [legOff] using h0)
  have := hf j hj hne; simp only [legOff] at this
  rw [this 72 (by simp), this 80 (by simp), this 96 (by simp)]; exact C j hj h0

set_option maxHeartbeats 4000000 in
theorem sy_lk : ∀ j < 8, lk 2 (legOff j 72) 8 Tr11.sync.effs = .hit (V.ite (sel j) mmN (fld 2 (legOff j 72) 8)) ∧
    lk 2 (legOff j 80) 8 Tr11.sync.effs = .hit (V.ite (sel j) imN (fld 2 (legOff j 80) 8)) ∧
    lk 2 (legOff j 96) 8 Tr11.sync.effs = .hit (V.ite (sel j) Tr11.lockS (fld 2 (legOff j 96) 8)) ∧
    lk 2 (legOff j 0) 1 Tr11.sync.effs = .miss := by
  intro j hj; rcases j with _ | _ | _ | _ | _ | _ | _ | _ | j <;> first | exact ⟨rfl, rfl, rfl, rfl⟩ | omega

theorem sy_idx : ∀ e ∈ Tr11.sync.effs, e.idx ∈ [0, 1, 2] := by decide +kernel

/-- the lock rebalance moves the header and the found leg's lock by the same amount -/
theorem lockS_step {ix : Ix} {db : Db} (a F : Nat) (ha : eval ix db (leg 96 8) = a) (hF : eval ix db (u64 2 Rf.F_lockedMm) = F)
    (haF : a ≤ F) (hFw : F < W64)
    (k4 : evalC ix db Tr11.dn = true → eval ix db Tr11.dD ≤ F) (k5 : evalC ix db Tr11.upC = true → F + eval ix db Tr11.dU < W64) :
    eval ix db Tr11.flockS + a = F + eval ix db Tr11.lockS ∧ eval ix db Tr11.flockS < W64 ∧ eval ix db Tr11.lockS < W64 := by
  have aw : a < W64 := by omega
  simp only [Tr11.flockS, Tr11.lockS, ev_ite]
  by_cases hd : evalC ix db Tr11.dn = true
  · have h4 := k4 hd; rw [if_pos hd, if_pos hd]
    have hd' := hd; simp only [Tr11.dn, Tr11.lk0, Impl.lt, evalC, ha] at hd'
    have hlt : eval ix db mmN < a := by simp at hd'; omega
    have e115 : eval ix db Tr11.dD = a - eval ix db mmN := by
      simp only [Tr11.dD, Tr11.lk0]; rw [ev_sub (by rw [ha]; omega) (by rw [ha]; omega), ha]
    rw [ev_sub (by rw [hF]; exact h4) (by rw [hF]; exact hFw), hF, e115]; omega
  · rw [if_neg hd, if_neg hd]
    by_cases hu : evalC ix db Tr11.upC = true
    · have h5 := k5 hu; rw [if_pos hu, if_pos hu, ev_add (by rw [hF]; exact h5), Tr11.lk0, ev_add (by rw [ha]; omega), ha, hF]; omega
    · rw [if_neg hu, if_neg hu, Tr11.lk0, ha, hF]; omega

/-- SYNC KEEPS THE LEDGER -/
theorem sy_step {Wd : World} {ix : Ix} {db post : Db} (r : run Wd Tr11.sync ix db = .ok post) (hk : K3 ix)
    (s0 : (db (ix.key 0)).data.size ≠ 976) (s1 : (db (ix.key 1)).data.size ≠ 976) : LL ix.prog db → LL ix.prog post := by
  obtain ⟨ok, rfl⟩ := run_eff r rfl
  have g := fun c e (m : (c, e) ∈ Tr11.sync.checks) => ok _ m
  have k1 := g _ _ (by simp [Tr11.sync] : (noCarry (keep Rf.F_mm (leg 72 8)) mmN, E_OVERFLOW) ∈ Tr11.sync.checks)
  have k2 := g _ _ (by simp [Tr11.sync] : (noCarry (keep Rf.F_im (leg 80 8)) imN, E_OVERFLOW) ∈ Tr11.sync.checks)
  have k4 := g _ _ (by simp [Tr11.sync] : (wh Tr11.dn (.le Tr11.dD (u64 2 Rf.F_lockedMm)), E_OVERFLOW) ∈ Tr11.sync.checks)
  have k5 := g _ _ (by simp [Tr11.sync] : (wh Tr11.upC (noCarry (u64 2 Rf.F_lockedMm) Tr11.dU), E_OVERFLOW) ∈ Tr11.sync.checks)
  simp only [evalC, decide_eq_true_eq] at k1 k2
  refine kern_LL sy_idx hk s0 s1 rfl fun hs ⟨⟨Lm, Li, Ll⟩, C⟩ => ⟨⟨?_, ?_, ?_⟩, ?_⟩
  · exact marg_step sy_idx hk hs 72 96 mmN (by decide) (by decide) (fun j hj => (sy_lk j hj).1) rfl k1 (fun h => (none_marg h).1) Lm
  · exact marg_step sy_idx hk hs 80 104 imN (by decide) (by decide) (fun j hj => (sy_lk j hj).2.1) rfl k2 (fun h => (none_marg h).2) Li
  · have k4' : evalC ix db Tr11.dn = true → eval ix db Tr11.dD ≤ rd (db (ix.key 2)).data 16 8 := fun h => by
      have := k4; simp only [wh, evalC, h] at this; simpa [u64, eval, Rf.F_lockedMm] using this
    have k5' : evalC ix db Tr11.upC = true → rd (db (ix.key 2)).data 16 8 + eval ix db Tr11.dU < W64 := fun h => by
      have := k5; simp only [wh, evalC, h] at this; simpa [u64, eval, Rf.F_lockedMm] using this
    simp only [u64At, legSum] at Ll ⊢
    refine lock_ledger sy_idx hk hs _ _ (fun j hj => (sy_lk j hj).2.2.1) rfl
      (fun a ha haF => lockS_step a _ ha (by simp [u64, eval, Rf.F_lockedMm]) haF (rd8 _ _) k4' k5') (fun hn => ?_) Ll
    simp only [Tr11.lockS, Tr11.lk0, Tr11.dn, Tr11.upC, Tr11.dU, ev_ite, Impl.lt, evalC, none_leg hn, (none_marg hn).1]; simp [eval]
  · refine clean_keep sy_idx hk hs (fun j hj => (sy_lk j hj).2.2.2) (fun j hj hne o ho => ?_) C
    simp at ho; rcases ho with rfl | rfl | rfl
    · rw [sel_rd sy_idx hk hs 72 8 (by decide) _ (fun j hj => (sy_lk j hj).1) j hj, if_neg hne]
    · rw [sel_rd sy_idx hk hs 80 8 (by decide) _ (fun j hj => (sy_lk j hj).2.1) j hj, if_neg hne]
    · rw [sel_rd sy_idx hk hs 96 8 (by decide) _ (fun j hj => (sy_lk j hj).2.2.1) j hj, if_neg hne]

/-! settle: only the found leg's lock and the header lock move (by the firewall's lock burn) -/
set_option maxHeartbeats 4000000 in
theorem se_lk : ∀ j < 8, lk 2 (legOff j 96) 8 Tr11.settle.effs = .hit (V.ite (sel j) Rf.lock1 (fld 2 (legOff j 96) 8)) ∧
    lk 2 (legOff j 72) 8 Tr11.settle.effs = .miss ∧ lk 2 (legOff j 80) 8 Tr11.settle.effs = .miss ∧
    lk 2 (legOff j 0) 1 Tr11.settle.effs = .miss := by
  intro j hj; rcases j with _ | _ | _ | _ | _ | _ | _ | _ | j <;> first | exact ⟨rfl, rfl, rfl, rfl⟩ | omega
theorem se_idx : ∀ e ∈ Tr11.settle.effs, e.idx ∈ [0, 1, 2] := by decide +kernel

theorem lock1_step {ix : Ix} {db : Db} (a F : Nat) (ha : eval ix db (leg 96 8) = a) (hF : eval ix db (u64 2 Rf.F_lockedMm) = F)
    (haF : a ≤ F) (hFw : F < W64) (k3 : evalC ix db (Rf.lp (Rf.pos Rf.c133)) = true → eval ix db Rf.c133 ≤ F) :
    eval ix db Rf.flock1 + a = F + eval ix db Rf.lock1 ∧ eval ix db Rf.flock1 < W64 ∧ eval ix db Rf.lock1 < W64 := by
  have hc : eval ix db Rf.c133 ≤ a := ha ▸ ev_mn_le _ _
  simp only [Rf.flock1, Rf.lock1, ev_ite]
  by_cases h : evalC ix db (Rf.lp (Rf.pos Rf.c133)) = true
  · have := k3 h; rw [if_pos h, if_pos h]
    rw [ev_sub (by rw [hF]; omega) (by rw [hF]; omega), ev_sub (by rw [ha]; omega) (by rw [ha]; omega), ha, hF]; omega
  · rw [if_neg h, if_neg h, ha, hF]; omega

/-- SETTLE KEEPS THE LEDGER -/
theorem se_step {Wd : World} {ix : Ix} {db post : Db} (r : run Wd Tr11.settle ix db = .ok post) (hk : K3 ix)
    (s0 : (db (ix.key 0)).data.size ≠ 976) (s1 : (db (ix.key 1)).data.size ≠ 976) : LL ix.prog db → LL ix.prog post := by
  obtain ⟨ok, rfl⟩ := run_eff r rfl
  have k3 := ok _ (by simp [Tr11.settle] : (wh (Rf.lp (Rf.pos Rf.c133)) (.le Rf.c133 (u64 2 Rf.F_lockedMm)), E_OVERFLOW) ∈ Tr11.settle.checks)
  have k3' : evalC ix db (Rf.lp (Rf.pos Rf.c133)) = true → eval ix db Rf.c133 ≤ rd (db (ix.key 2)).data 16 8 := fun h => by
    have := k3; simp only [wh, evalC, h] at this; simpa [u64, eval, Rf.F_lockedMm] using this
  have m := fun o w (h : lk 2 o w Tr11.settle.effs = .miss) => miss_rd (db := db) se_idx hk o w h
  refine kern_LL se_idx hk s0 s1 rfl fun hs ⟨⟨Lm, Li, Ll⟩, C⟩ => ⟨⟨?_, ?_, ?_⟩, ?_⟩
  · simp only [u64At, legSum] at Lm ⊢; rw [m 96 8 rfl, Lm]; congr 1
    exact List.map_congr_left fun j hj => (m _ 8 (se_lk j (List.mem_range.1 hj)).2.1).symm
  · simp only [u64At, legSum] at Li ⊢; rw [m 104 8 rfl, Li]; congr 1
    exact List.map_congr_left fun j hj => (m _ 8 (se_lk j (List.mem_range.1 hj)).2.2.1).symm
  · simp only [u64At, legSum] at Ll ⊢
    refine lock_ledger se_idx hk hs _ _ (fun j hj => (se_lk j hj).1) rfl
      (fun a ha haF => lock1_step a _ ha (by simp [u64, eval, Rf.F_lockedMm]) haF (rd8 _ _) k3') (fun hn => ?_) Ll
    have hc0 : eval ix db Rf.c133 = 0 := by
      unfold Rf.c133; have := ev_mn_le (ix := ix) (db := db) Rf.c131 (leg 96 8); rw [none_leg hn] at this; omega
    have : evalC ix db (Rf.lp (Rf.pos Rf.c133)) = false := by simp [Rf.lp, Rf.pos, evalC, Impl.lt, eval, hc0]
    simp only [Rf.lock1, ev_ite, this]; simp [none_leg hn]
  · refine clean_keep se_idx hk hs (fun j hj => (se_lk j hj).2.2.2) (fun j hj hne o ho => ?_) C
    simp at ho; rcases ho with rfl | rfl | rfl
    · exact m _ 8 (se_lk j hj).2.1
    · exact m _ 8 (se_lk j hj).2.2.1
    · rw [sel_rd se_idx hk hs 96 8 (by decide) _ (fun j hj => (se_lk j hj).1) j hj, if_neg hne]

/-! alloc: a new slot is an inactive one; its margins and lock were 0 (Clean) and are written 0 -/
theorem free1_zero {ix : Ix} {db : Db} {n : Nat} (hn : eval ix db Tr11.free1 = n) (h8 : n < 8) :
    rd (db (ix.key 2)).data (legOff n 0) 1 = 0 := by
  simp only [Tr11.free1, range8, List.foldr, eval, evalC, beq_iff_eq] at hn
  repeat' split at hn
  all_goals first | omega | (subst hn; simp_all [legOff])

set_option maxHeartbeats 4000000 in
theorem al_lk : ∀ j < 8, lk 2 (legOff j 0) 1 Tr11.alloc.effs = .hit (V.ite (Tr11.newAt j) (lit 1) (fld 2 (legOff j 0) 1)) ∧
    lk 2 (legOff j 72) 8 Tr11.alloc.effs = .hit (V.ite (Tr11.newAt j) (lit 0) (fld 2 (legOff j 72) 8)) ∧
    lk 2 (legOff j 80) 8 Tr11.alloc.effs = .hit (V.ite (Tr11.newAt j) (lit 0) (fld 2 (legOff j 80) 8)) ∧
    lk 2 (legOff j 96) 8 Tr11.alloc.effs = .hit (V.ite (Tr11.newAt j) (lit 0) (fld 2 (legOff j 96) 8)) := by
  intro j hj; rcases j with _ | _ | _ | _ | _ | _ | _ | _ | j <;> first | exact ⟨rfl, rfl, rfl, rfl⟩ | omega
theorem al_idx : ∀ e ∈ Tr11.alloc.effs, e.idx ∈ [0, 1, 2] := by decide +kernel

theorem ite_rd {ix : Ix} {db : Db} {es : List E} (hidx : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hk : K3 ix)
    (hs : (db (ix.key 2)).data.size = 976) (o w : Nat) (ho : o + w ≤ 976) (c : C) (v : V)
    (hlk : lk 2 o w es = .hit (V.ite c v (fld 2 o w))) :
    rd (applyE ix db es db (ix.key 2)).data o w = if evalC ix db c = true then eval ix db v % 256 ^ w else rd (db (ix.key 2)).data o w := by
  rw [rd_hit _ _ 2 o w _ _ _ (keysOkS ix es [0, 1, 2] hidx hk 2 (by simp)) hlk (by omega)]
  have hr := rd_lt w (db (ix.key 2)).data o
  simp only [eval]; split <;> simp [Nat.mod_eq_of_lt hr]

/-- ALLOC KEEPS THE LEDGER -/
theorem al_step {Wd : World} {ix : Ix} {db post : Db} (r : run Wd Tr11.alloc ix db = .ok post) (hk : K3 ix)
    (s0 : (db (ix.key 0)).data.size ≠ 976) (s1 : (db (ix.key 1)).data.size ≠ 976) : LL ix.prog db → LL ix.prog post := by
  obtain ⟨-, rfl⟩ := run_eff r rfl
  have m := fun o w (h : lk 2 o w Tr11.alloc.effs = .miss) => miss_rd (db := db) al_idx hk o w h
  refine kern_LL al_idx hk s0 s1 rfl fun hs ⟨⟨Lm, Li, Ll⟩, C⟩ => ?_
  -- a new slot was inactive, so its margins and lock were already 0
  have na : ∀ j < 8, evalC ix db (Tr11.newAt j) = true → rd (db (ix.key 2)).data (144 + 104 * j) 1 = 0 := fun j hj h => by
    simp only [Tr11.newAt, evalC, Bool.and_eq_true, beq_iff_eq, eval] at h
    simpa [legOff] using free1_zero h.2 hj
  have F := fun j (hj : j < 8) o (ho : o ∈ [72, 80, 96]) =>
    show rd (applyE ix db Tr11.alloc.effs db (ix.key 2)).data (144 + 104 * j + o) 8 = rd (db (ix.key 2)).data (144 + 104 * j + o) 8 by
      have L := al_lk j hj
      simp at ho; rcases ho with rfl | rfl | rfl
      · have e := ite_rd al_idx hk hs _ 8 (by simp only [legOff]; omega) _ _ L.2.1; simp only [legOff] at e; rw [e]; split
        · next h => simp [eval, (C j hj (na j hj h)).1]
        · rfl
      · have e := ite_rd al_idx hk hs _ 8 (by simp only [legOff]; omega) _ _ L.2.2.1; simp only [legOff] at e; rw [e]; split
        · next h => simp [eval, (C j hj (na j hj h)).2.1]
        · rfl
      · have e := ite_rd al_idx hk hs _ 8 (by simp only [legOff]; omega) _ _ L.2.2.2; simp only [legOff] at e; rw [e]; split
        · next h => simp [eval, (C j hj (na j hj h)).2.2]
        · rfl
  refine ⟨⟨?_, ?_, ?_⟩, fun j hj h0 => ?_⟩
  · simp only [u64At, legSum] at Lm ⊢; rw [m 96 8 rfl, Lm]; congr 1
    exact List.map_congr_left fun j hj => (F j (List.mem_range.1 hj) 72 (by simp)).symm
  · simp only [u64At, legSum] at Li ⊢; rw [m 104 8 rfl, Li]; congr 1
    exact List.map_congr_left fun j hj => (F j (List.mem_range.1 hj) 80 (by simp)).symm
  · simp only [u64At, legSum] at Ll ⊢; rw [m 16 8 rfl, Ll]; congr 1
    exact List.map_congr_left fun j hj => (F j (List.mem_range.1 hj) 96 (by simp)).symm
  · have a := ite_rd al_idx hk hs _ 1 (by simp only [legOff]; omega) _ _ (al_lk j hj).1
    simp only [legOff, Nat.add_zero] at a; rw [a] at h0; split at h0
    · simp [eval] at h0
    · rw [F j hj 72 (by simp), F j hj 80 (by simp), F j hj 96 (by simp)]; exact C j hj h0

/-! free: a flat, settled, unlocked leg with no margins is zeroed -/
theorem rd1_of8 (d : ByteArray) (o : Nat) : rd d o 1 = rd d o 8 % 256 := by
  have hb : bt d o < 256 := (d.data.getD o 0).toNat_lt
  unfold rd; unfold rd; simp only [Nat.mul_zero, Nat.add_zero]; omega

set_option maxHeartbeats 4000000 in
theorem fr_lk : ∀ j < 8, ∀ o ∈ [0, 72, 80, 96], lk 2 (legOff j o) 8 Tr11.free.effs =
    .hit (V.ite (.and (sel j) Tr11.freeC) (lit 0) (fld 2 (legOff j o) 8)) := by
  intro j hj o ho; simp at ho
  rcases j with _ | _ | _ | _ | _ | _ | _ | _ | j <;> (try omega) <;> rcases ho with rfl | rfl | rfl | rfl <;> rfl
theorem fr_idx : ∀ e ∈ Tr11.free.effs, e.idx ∈ [0, 1, 2] := by decide +kernel

/-- the slot free zeroes held no margins and no lock -/
theorem fr_zero {ix : Ix} {db : Db}
    (hz : evalC ix db Tr11.freeC = true → eval ix db (leg 72 8) = 0 ∧ eval ix db (leg 80 8) = 0) :
    ∀ j < 8, evalC ix db (.and (sel j) Tr11.freeC) = true → ∀ o ∈ [72, 80, 96], rd (db (ix.key 2)).data (legOff j o) 8 = 0 := by
  intro j hj h o ho
  simp only [evalC, Bool.and_eq_true] at h
  have hn : eval ix db legIdx = j := by simpa [sel, evalC, eval] using h.1
  have hf := h.2; have z2 := hz hf
  have hl : eval ix db (leg 96 8) = 0 := by simp only [Tr11.freeC, evalC, Bool.and_eq_true, beq_iff_eq] at hf; exact hf.2.2.2
  simp at ho; rcases ho with rfl | rfl | rfl
  · rw [← ev_leg hn hj]; exact z2.1
  · rw [← ev_leg hn hj]; exact z2.2
  · rw [← ev_leg hn hj]; exact hl

/-- FREE KEEPS THE LEDGER, given the freed leg holds no margins -/
theorem fr_step {Wd : World} {ix : Ix} {db post : Db} (r : run Wd Tr11.free ix db = .ok post) (hk : K3 ix)
    (s0 : (db (ix.key 0)).data.size ≠ 976) (s1 : (db (ix.key 1)).data.size ≠ 976)
    (hz : evalC ix db Tr11.freeC = true → eval ix db (leg 72 8) = 0 ∧ eval ix db (leg 80 8) = 0) :
    LL ix.prog db → LL ix.prog post := by
  obtain ⟨-, rfl⟩ := run_eff r rfl
  have m := fun o w (h : lk 2 o w Tr11.free.effs = .miss) => miss_rd (db := db) fr_idx hk o w h
  refine kern_LL fr_idx hk s0 s1 rfl fun hs ⟨⟨Lm, Li, Ll⟩, C⟩ => ?_
  have W := fun j (hj : j < 8) o (ho : o ∈ [0, 72, 80, 96]) =>
    ite_rd fr_idx hk hs (legOff j o) 8 (by simp at ho; simp only [legOff]; omega) _ _ (fr_lk j hj o ho)
  have z := fr_zero hz
  have F := fun j (hj : j < 8) o (ho : o ∈ [72, 80, 96]) =>
    show rd (applyE ix db Tr11.free.effs db (ix.key 2)).data (144 + 104 * j + o) 8 = rd (db (ix.key 2)).data (144 + 104 * j + o) 8 by
      have := W j hj o (by simp at ho ⊢; omega); simp only [legOff] at this; rw [this]; split
      · next h => have := z j hj h o ho; simp only [legOff] at this; simp [eval, this]
      · rfl
  refine ⟨⟨?_, ?_, ?_⟩, fun j hj h0 => ?_⟩
  · simp only [u64At, legSum] at Lm ⊢; rw [m 96 8 rfl, Lm]; congr 1
    exact List.map_congr_left fun j hj => (F j (List.mem_range.1 hj) 72 (by simp)).symm
  · simp only [u64At, legSum] at Li ⊢; rw [m 104 8 rfl, Li]; congr 1
    exact List.map_congr_left fun j hj => (F j (List.mem_range.1 hj) 80 (by simp)).symm
  · simp only [u64At, legSum] at Ll ⊢; rw [m 16 8 rfl, Ll]; congr 1
    exact List.map_congr_left fun j hj => (F j (List.mem_range.1 hj) 96 (by simp)).symm
  · rw [F j hj 72 (by simp), F j hj 80 (by simp), F j hj 96 (by simp)]
    rw [rd1_of8] at h0; have w0 := W j hj 0 (by simp); simp only [legOff, Nat.add_zero] at w0; rw [w0] at h0
    split at h0
    · next h => have := z j hj h; simp only [legOff] at this; exact ⟨this 72 (by simp), this 80 (by simp), this 96 (by simp)⟩
    · rw [← rd1_of8] at h0; exact C j hj h0

end kern

/-! ===== the trade's own stages: their writes miss the portfolios' ledger fields ===== -/
section stages
open Impl.Tr11

abbrev S4 : List Nat := [0, 1, 2, 4]
abbrev K5 (ix : Ix) : Prop := ∀ i ∈ S4, ∀ j ∈ S4, i ≠ j → ix.key i ≠ ix.key j

theorem k5_of {ix : Ix} {db : Db} (h : evalC ix db (.nodup 5) = true) : K5 ix := by
  intro i hi j hj hne; simp at hi hj; exact nodup_ne h (by omega) (by omega) hne

theorem k3_at {ix : Ix} (hk : K5 ix) {p : Nat} (hp : p = 2 ∨ p = 4) : K3 (at3 ix p) := by
  intro i hi j hj hne; simp at hi hj
  have e : ∀ q, (at3 ix p).key q = if q = 0 then ix.key 0 else if q = 1 then ix.key 1 else if q = 2 then ix.key p else 0 := by
    intro q; simp only [Ix.key, at3]; rcases q with _ | _ | _ | q <;> simp
  rw [e, e]
  rcases hp with rfl | rfl <;> rcases hi with rfl | rfl | rfl <;> rcases hj with rfl | rfl | rfl <;> simp at hne ⊢ <;>
    first | exact hk 0 (by simp) 1 (by simp) (by decide) | exact (hk 0 (by simp) 1 (by simp) (by decide)).symm
          | exact hk 0 (by simp) 2 (by simp) (by decide) | exact (hk 0 (by simp) 2 (by simp) (by decide)).symm
          | exact hk 1 (by simp) 2 (by simp) (by decide) | exact (hk 1 (by simp) 2 (by simp) (by decide)).symm
          | exact hk 0 (by simp) 4 (by simp) (by decide) | exact (hk 0 (by simp) 4 (by simp) (by decide)).symm
          | exact hk 1 (by simp) 4 (by simp) (by decide) | exact (hk 1 (by simp) 4 (by simp) (by decide)).symm

theorem at3_key0 (ix : Ix) (p : Nat) : (at3 ix p).key 0 = ix.key 0 := rfl
theorem at3_key1 (ix : Ix) (p : Nat) : (at3 ix p).key 1 = ix.key 1 := rfl
theorem at3_key2 (ix : Ix) (p : Nat) : (at3 ix p).key 2 = ix.key p := rfl
theorem at3_prog (ix : Ix) (p : Nat) : (at3 ix p).prog = ix.prog := rfl

/-- a stage of the trade's own whose writes miss both portfolios' footprints -/
theorem nstep {Wd : World} {h : H} {ix : Ix} {db post : Db} (r : run Wd h ix db = .ok post) (hc : h.cpi = none)
    (hidx : ∀ e ∈ h.effs, e.idx ∈ S4) (hk : K5 ix) (s0 : (db (ix.key 0)).data.size ≠ 976) (s1 : (db (ix.key 1)).data.size ≠ 976)
    (m2 : missAll 2 h.effs = true) (m4 : missAll 4 h.effs = true) : LL ix.prog db → LL ix.prog post :=
  neutral S4 r hc hidx hk fun i hi => by
    simp at hi; rcases hi with rfl | rfl | rfl | rfl
    · exact .inl s0
    · exact .inl s1
    · exact .inr m2
    · exact .inr m4

theorem ob_idx : ∀ e ∈ openBook.effs, e.idx ∈ S4 := by decide +kernel
theorem ob_m2 : missAll 2 openBook.effs = true := by decide +kernel
theorem ob_m4 : missAll 4 openBook.effs = true := by decide +kernel
theorem cb_idx : ∀ e ∈ closeBook.effs, e.idx ∈ S4 := by decide +kernel
theorem cb_m2 : missAll 2 closeBook.effs = true := by decide +kernel
theorem cb_m4 : missAll 4 closeBook.effs = true := by decide +kernel
theorem sp_idx (a b : Nat) (ha : a = 2 ∨ a = 4) (hb : b = 2 ∨ b = 4) (c : C) : ∀ e ∈ (spread a b c).effs, e.idx ∈ S4 := by
  intro e he; simp [spread] at he; rcases he with rfl | rfl <;> simp [E.idx] <;> omega
abbrev spO := spread 2 4 (.eq (lit 0) (lit 0))
abbrev spC := spread 4 2 (.not (.eq (lit 0) (lit 0)))
theorem spO_m : missAll 2 spO.effs = true ∧ missAll 4 spO.effs = true := by decide +kernel
theorem spC_m : missAll 2 spC.effs = true ∧ missAll 4 spC.effs = true := by decide +kernel

end stages

/-! the free premise: after a sync, a flat found leg holds no margins; untouched reads keep that -/
section sf
open Impl.Rf (legIdx sel leg mmN imN opn eff marg marg0 legOff)

def SF (ix : Ix) (db : Db) : Prop :=
  eval ix db (leg 1 1) = 0 → eval ix db (leg 72 8) = 0 ∧ eval ix db (leg 80 8) = 0

theorem idx_congr {ix : Ix} {db db' : Db}
    (h2 : ∀ j < 8, rd (db' (ix.key 2)).data (legOff j 0) 1 = rd (db (ix.key 2)).data (legOff j 0) 1 ∧
      rd (db' (ix.key 2)).data (legOff j 8) 8 = rd (db (ix.key 2)).data (legOff j 8) 8)
    (h1 : rd (db' (ix.key 1)).data Rf.M_marketId 8 = rd (db (ix.key 1)).data Rf.M_marketId 8) :
    eval ix db' legIdx = eval ix db legIdx := by
  have hm : ∀ j < 8, evalC ix db' (Rf.match_ j) = evalC ix db (Rf.match_ j) := fun j hj => by
    simp only [Rf.match_, evalC, eval, Impl.ne, u64, (h2 j hj).1, (h2 j hj).2, h1]
  simp only [legIdx, range8, List.foldr, eval, hm 0 (by decide), hm 1 (by decide), hm 2 (by decide), hm 3 (by decide), hm 4 (by decide), hm 5 (by decide), hm 6 (by decide), hm 7 (by decide)]

theorem leg_congr {ix : Ix} {db db' : Db} (hn : eval ix db' legIdx = eval ix db legIdx) (o w : Nat)
    (h : ∀ j < 8, rd (db' (ix.key 2)).data (legOff j o) w = rd (db (ix.key 2)).data (legOff j o) w) :
    eval ix db' (leg o w) = eval ix db (leg o w) := by
  rcases Nat.lt_or_ge (eval ix db legIdx) 8 with h8 | h8
  · rw [ev_leg hn h8, ev_leg rfl h8, h _ h8]
  · have e : eval ix db legIdx = 8 := by have := @idx_le ix db; omega
    rw [none_leg e, none_leg (hn.trans e)]

/-- the reads SF depends on -/
def sfR : List (Nat × Nat) := (List.range 8).flatMap fun j => [(legOff j 0, 1), (legOff j 1, 1), (legOff j 8, 8), (legOff j 72, 8), (legOff j 80, 8)]
theorem sfR_mem {j : Nat} (hj : j < 8) : ∀ f ∈ [(legOff j 0, 1), (legOff j 1, 1), (legOff j 8, 8), (legOff j 72, 8), (legOff j 80, 8)], f ∈ sfR := by
  intro f hf; simp only [sfR, List.mem_flatMap, List.mem_range]; exact ⟨j, hj, hf⟩

theorem sf_congr {ix : Ix} {db db' : Db} (h2 : ∀ f ∈ sfR, rd (db' (ix.key 2)).data f.1 f.2 = rd (db (ix.key 2)).data f.1 f.2)
    (h1 : rd (db' (ix.key 1)).data Rf.M_marketId 8 = rd (db (ix.key 1)).data Rf.M_marketId 8) : SF ix db → SF ix db' := by
  have hn := idx_congr (db := db) (db' := db') (fun j hj => ⟨h2 _ (sfR_mem hj (legOff j 0, 1) (by simp)), h2 _ (sfR_mem hj (legOff j 8, 8) (by simp))⟩) h1
  have c := fun o w (ho : ∀ j < 8, (legOff j o, w) ∈ sfR) => leg_congr hn o w fun j hj => h2 _ (ho j hj)
  intro S e
  rw [c 1 1 fun j hj => sfR_mem hj (legOff j 1, 1) (by simp)] at e
  rw [c 72 8 fun j hj => sfR_mem hj (legOff j 72, 8) (by simp), c 80 8 fun j hj => sfR_mem hj (legOff j 80, 8) (by simp)]; exact S e

set_option maxHeartbeats 4000000 in
theorem sy_lk2 : ∀ j < 8, lk 2 (legOff j 1) 1 Tr11.sync.effs = .miss ∧ lk 2 (legOff j 8) 8 Tr11.sync.effs = .miss := by
  intro j hj; rcases j with _ | _ | _ | _ | _ | _ | _ | _ | j <;> first | exact ⟨rfl, rfl⟩ | omega

/-- after a sync the found leg, if flat, holds no margins -/
theorem sy_sf {Wd : World} {ix : Ix} {db post : Db} (r : run Wd Tr11.sync ix db = .ok post) (hk : K3 ix)
    (hs : (db (ix.key 2)).data.size = 976) : SF ix post := by
  obtain ⟨ok, rfl⟩ := run_eff r rfl
  have m := fun o w (h : lk 2 o w Tr11.sync.effs = .miss) => miss_rd (db := db) sy_idx hk o w h
  have hn := idx_congr (db := db) (db' := applyE ix db Tr11.sync.effs db)
    (fun j hj => ⟨m _ _ (sy_lk j hj).2.2.2, m _ _ (sy_lk2 j hj).2⟩)
    (rd_miss _ _ 1 _ _ _ _ (keysOkS ix _ [0, 1, 2] sy_idx hk 1 (by simp)) rfl)
  intro e
  rcases Nat.lt_or_ge (eval ix db legIdx) 8 with h8 | h8
  · rw [ev_leg (hn.trans rfl) h8] at e ⊢; rw [ev_leg (hn.trans rfl) h8]
    rw [m _ _ (sy_lk2 _ h8).1] at e
    have ho : evalC ix db opn = false := by simp [opn, Rf.side, evalC, Impl.ne, eval, ev_leg rfl h8, e]
    have he : eval ix db eff = 0 := by simp [eff, eval, ho]
    rw [sel_rd sy_idx hk hs 72 8 (by decide) _ (fun j hj => (sy_lk j hj).1) _ h8, sel_rd sy_idx hk hs 80 8 (by decide) _
      (fun j hj => (sy_lk j hj).2.1) _ h8, if_pos rfl, if_pos rfl]
    constructor <;> simp [mmN, imN, marg, marg0, eval, evalC, ho, he]
  · have e8 : eval ix db legIdx = 8 := by have := @idx_le ix db; omega
    rw [none_leg (hn.trans e8), none_leg (hn.trans e8)]; exact ⟨rfl, rfl⟩

/-- the free premise from SF -/
theorem fr_prem {ix : Ix} {db : Db} (S : SF ix db) : evalC ix db Tr11.freeC = true → eval ix db (leg 72 8) = 0 ∧ eval ix db (leg 80 8) = 0 := by
  intro h; simp only [Tr11.freeC, evalC, Bool.and_eq_true, beq_iff_eq] at h; exact S h.2.1.1

end sf

/-! ===== the stage chains ===== -/
section chain
open Impl.Tr11

theorem bind_ok {ε α β : Type} {x : Except ε α} {f : α → Except ε β} {b : β} (h : x >>= f = .ok b) :
    ∃ a, x = .ok a ∧ f a = .ok b := by
  cases x with
  | error e => cases h
  | ok a => exact ⟨a, rfl, h⟩

/-- the ledger, and dex / market accounts that are not portfolios -/
def I (ix : Ix) (d : Db) : Prop := LL ix.prog d ∧ (d (ix.key 0)).data.size ≠ 976 ∧ (d (ix.key 1)).data.size ≠ 976

theorem kI {Wd : World} {h : H} {ix : Ix} {d d' : Db} {p : Nat} (hp : p = 2 ∨ p = 4) (hk : K5 ix) (hc : h.cpi = none)
    (r : run Wd h (at3 ix p) d = .ok d')
    (st : run Wd h (at3 ix p) d = .ok d' → K3 (at3 ix p) → (d ((at3 ix p).key 0)).data.size ≠ 976 →
      (d ((at3 ix p).key 1)).data.size ≠ 976 → LL (at3 ix p).prog d → LL (at3 ix p).prog d') : I ix d → I ix d' :=
  fun ⟨L, s0, s1⟩ => ⟨st r (k3_at hk hp) s0 s1 L, by rw [(run_keep r hc _).2]; exact s0, by rw [(run_keep r hc _).2]; exact s1⟩

theorem nI {Wd : World} {h : H} {ix : Ix} {d d' : Db} (hk : K5 ix) (hc : h.cpi = none) (r : run Wd h ix d = .ok d')
    (hidx : ∀ e ∈ h.effs, e.idx ∈ S4) (m2 : missAll 2 h.effs = true) (m4 : missAll 4 h.effs = true) : I ix d → I ix d' :=
  fun ⟨L, s0, s1⟩ => ⟨nstep r hc hidx hk s0 s1 m2 m4 L, by rw [(run_keep r hc _).2]; exact s0, by rw [(run_keep r hc _).2]; exact s1⟩

/-- a stage of checks only -/
theorem eI {Wd : World} {h : H} {ix : Ix} {d d' : Db} (r : run Wd h ix d = .ok d') (he : h.effs = []) (hc : h.cpi = none) : d' = d := by
  obtain ⟨-, rfl⟩ := run_eff r hc; rw [he]; rfl

/-- MODE 0 KEEPS THE LEDGER -/
theorem open_I {Wd : World} {ix : Ix} {d post : Db} (hk : K5 ix) (r : runAll Wd (openStages ix) d = .ok post) : I ix d → I ix post := by
  simp only [openStages, runAll] at r
  obtain ⟨d1, r1, r⟩ := bind_ok r; obtain ⟨d2, r2, r⟩ := bind_ok r; obtain ⟨d3, r3, r⟩ := bind_ok r
  obtain ⟨d4, r4, r⟩ := bind_ok r; obtain ⟨d5, r5, r⟩ := bind_ok r; obtain ⟨d6, r6, r⟩ := bind_ok r
  obtain ⟨d7, r7, r⟩ := bind_ok r; obtain ⟨d8, r8, r⟩ := bind_ok r; obtain ⟨d9, r9, r⟩ := bind_ok r
  obtain ⟨d10, r10, r⟩ := bind_ok r; obtain ⟨d11, r11, r⟩ := bind_ok r; obtain ⟨d12, r12, r⟩ := bind_ok r
  obtain ⟨d13, r13, r⟩ := bind_ok r; obtain ⟨d14, r14, r⟩ := bind_ok r; cases r
  have l2 : (2 = 2 ∨ 2 = 4) := .inl rfl; have l4 : (4 = 2 ∨ 4 = 4) := .inr rfl
  rw [eI r1 rfl rfl, eI r13 rfl rfl, eI r14 rfl rfl] at *; rw [eI r4 rfl rfl] at r5
  intro i
  replace i := kI l2 hk rfl r2 al_step i; replace i := kI l4 hk rfl r3 al_step i
  replace i := kI l2 hk rfl r5 se_step i; replace i := kI l2 hk rfl r6 sy_step i
  replace i := kI l4 hk rfl r7 se_step i; replace i := kI l4 hk rfl r8 sy_step i
  replace i := nI hk rfl r9 (sp_idx 2 4 l2 l4 _) spO_m.1 spO_m.2 i; replace i := nI hk rfl r10 ob_idx ob_m2 ob_m4 i
  replace i := kI l2 hk rfl r11 sy_step i; exact kI l4 hk rfl r12 sy_step i

theorem sy_idx2 : ∀ e ∈ Tr11.sync.effs, e.idx ∈ [2] := by decide +kernel
theorem fr_idx2 : ∀ e ∈ Tr11.free.effs, e.idx ∈ [2] := by decide +kernel

/-- SF survives a stage that leaves the portfolio and the market accounts as they were -/
theorem sf_frame {ix' : Ix} {d d' : Db} (h2 : d' (ix'.key 2) = d (ix'.key 2)) (h1 : d' (ix'.key 1) = d (ix'.key 1)) :
    SF ix' d → SF ix' d' := sf_congr (fun _ _ => by rw [h2]) (by rw [h1])

/-- a kernel stage for the other portfolio leaves this one (and the market) alone -/
theorem sf_other {Wd : World} {h : H} {ix : Ix} {d d' : Db} {p q : Nat} (hk : K5 ix) (hp : p ∈ S4) (hq : q = 2 ∨ q = 4) (hpq : p ≠ q)
    (hc : h.cpi = none) (hidx : ∀ e ∈ h.effs, e.idx ∈ [2]) (r : run Wd h (at3 ix q) d = .ok d') : SF (at3 ix p) d → SF (at3 ix p) d' := by
  obtain ⟨-, rfl⟩ := run_eff r hc
  have fr := fun k (hk' : (at3 ix q).key 2 ≠ k) => frameS (at3 ix q) d h.effs [2] hidx k fun i hi => by simp at hi; subst hi; exact hk'
  have hq' : q ∈ S4 := by rcases hq with rfl | rfl <;> simp
  exact sf_frame (fr _ (hk q hq' p hp (Ne.symm hpq))) (fr _ (hk q hq' 1 (by simp) (by omega)))

def missSF (i : Nat) (es : List E) : Bool := sfR.all fun f => match lk i f.1 f.2 es with | .miss => true | _ => false
theorem missSF_spec {i : Nat} {es : List E} (h : missSF i es = true) : ∀ f ∈ sfR, lk i f.1 f.2 es = .miss := by
  intro f hf; have := List.all_eq_true.1 h f hf; split at this <;> simp_all

/-- SF survives a trade stage that misses the portfolio's leg reads and the market id -/
theorem sf_stage {Wd : World} {h : H} {ix : Ix} {d d' : Db} {p : Nat} (hk : K5 ix) (hp : p ∈ S4) (hc : h.cpi = none)
    (hidx : ∀ e ∈ h.effs, e.idx ∈ S4) (hm : missSF p h.effs = true) (h1 : lk 1 Rf.M_marketId 8 h.effs = .miss)
    (r : run Wd h ix d = .ok d') : SF (at3 ix p) d → SF (at3 ix p) d' := by
  obtain ⟨-, rfl⟩ := run_eff r hc
  exact sf_congr (fun f hf => rd_miss ix d p f.1 f.2 h.effs d (keysOkS ix _ S4 hidx hk p hp) (missSF_spec hm f hf))
    (rd_miss ix d 1 _ 8 h.effs d (keysOkS ix _ S4 hidx hk 1 (by simp)) h1)

theorem spC_sf : missSF 2 spC.effs = true ∧ missSF 4 spC.effs = true ∧ lk 1 Rf.M_marketId 8 spC.effs = .miss := by
  refine ⟨by decide +kernel, by decide +kernel, rfl⟩

theorem sz {Wd : World} {h : H} {ix : Ix} {d d' : Db} (r : run Wd h ix d = .ok d') (hc : h.cpi = none) (k : Key) :
    (d' k).data.size = (d k).data.size := (run_keep r hc k).2

/-- MODE 1 KEEPS THE LEDGER -/
theorem close_I {Wd : World} {ix : Ix} {d post : Db} (hk : K5 ix) (z2 : (d (ix.key 2)).data.size = 976)
    (z4 : (d (ix.key 4)).data.size = 976) (r : runAll Wd (closeStages ix) d = .ok post) : I ix d → I ix post := by
  simp only [closeStages, runAll] at r
  obtain ⟨d1, r1, r⟩ := bind_ok r; obtain ⟨d2, r2, r⟩ := bind_ok r; obtain ⟨d3, r3, r⟩ := bind_ok r
  obtain ⟨d4, r4, r⟩ := bind_ok r; obtain ⟨d5, r5, r⟩ := bind_ok r; obtain ⟨d6, r6, r⟩ := bind_ok r
  obtain ⟨d7, r7, r⟩ := bind_ok r; obtain ⟨d8, r8, r⟩ := bind_ok r; obtain ⟨d9, r9, r⟩ := bind_ok r
  obtain ⟨d10, r10, r⟩ := bind_ok r; obtain ⟨d11, r11, r⟩ := bind_ok r; obtain ⟨d12, r12, r⟩ := bind_ok r
  obtain ⟨d13, r13, r⟩ := bind_ok r; cases r
  have l2 : (2 = 2 ∨ 2 = 4) := .inl rfl; have l4 : (4 = 2 ∨ 4 = 4) := .inr rfl
  rw [eI r1 rfl rfl] at r2; rw [eI r10 rfl rfl] at r11; rw [eI r11 rfl rfl] at r12
  -- the free premises: each portfolio's last sync, then stages that leave its leg reads alone
  have h2 : (d6 (ix.key 2)).data.size = 976 := by rw [sz r6 rfl, sz r5 rfl, sz r4 rfl, sz r3 rfl, sz r2 rfl]; exact z2
  have h4 : (d7 (ix.key 4)).data.size = 976 := by rw [sz r7 rfl, sz r6 rfl, sz r5 rfl, sz r4 rfl, sz r3 rfl, sz r2 rfl]; exact z4
  have S2 := sf_stage hk (by simp) rfl (sp_idx 4 2 l4 l2 _) spC_sf.1 spC_sf.2.2 r9
    (sf_other hk (by simp) l4 (by decide) rfl sy_idx2 r8 (sy_sf r7 (k3_at hk l2) h2))
  have S4' := sf_stage hk (by simp) rfl (sp_idx 4 2 l4 l2 _) spC_sf.2.1 spC_sf.2.2 r9 (sy_sf r8 (k3_at hk l4) h4)
  have S4 := sf_other hk (by simp) l2 (by decide) rfl fr_idx2 r12 S4'
  intro i
  replace i := kI l2 hk rfl r2 se_step i; replace i := kI l2 hk rfl r3 sy_step i
  replace i := kI l4 hk rfl r4 se_step i; replace i := kI l4 hk rfl r5 sy_step i
  replace i := nI hk rfl r6 cb_idx cb_m2 cb_m4 i
  replace i := kI l2 hk rfl r7 sy_step i; replace i := kI l4 hk rfl r8 sy_step i
  replace i := nI hk rfl r9 (sp_idx 4 2 l4 l2 _) spC_m.1 spC_m.2 i
  replace i := kI l2 hk rfl r12 (fun r k s0 s1 => fr_step r k s0 s1 (fr_prem S2)) i
  exact kI l4 hk rfl r13 (fun r k s0 s1 => fr_step r k s0 s1 (fr_prem S4)) i

end chain

/-! ===== refresh keeps Clean; other programs keep it; the trace ===== -/
section trace
open Impl.Rf (legIdx sel leg freed probe legOff)

set_option maxHeartbeats 4000000 in
theorem rf_lk0 : ∀ j < 8, lk 2 (legOff j 0) 1 refresh.effs =
    .hit (V.ite (sel j) (V.ite probe (fld 2 (legOff j 0) 1) (.ite freed (lit 0) (leg 0 1))) (fld 2 (legOff j 0) 1)) := by
  intro j hj; rcases j with _ | _ | _ | _ | _ | _ | _ | _ | j <;> first | rfl | omega

theorem rd1_mod (d : ByteArray) (o : Nat) : rd d o 1 % 256 = rd d o 1 := Nat.mod_eq_of_lt (by simpa using rd_lt 1 d o)

/-- refresh's portfolio: a slot left inactive holds nothing (freed, or untouched and clean before) -/
theorem rf_clean2 {ix : Ix} {db : Db} (ok : Ok ix db refresh.checks) (K : KeysOk ix 2 refresh.effs)
    (Cl : ∀ j < 8, rd (db (ix.key 2)).data (144 + 104 * j) 1 = 0 →
      rd (db (ix.key 2)).data (144 + 104 * j + 72) 8 = 0 ∧ rd (db (ix.key 2)).data (144 + 104 * j + 80) 8 = 0 ∧
      rd (db (ix.key 2)).data (144 + 104 * j + 96) 8 = 0) :
    ∀ j < 8, rd (applyE ix db refresh.effs db (ix.key 2)).data (144 + 104 * j) 1 = 0 →
      rd (applyE ix db refresh.effs db (ix.key 2)).data (144 + 104 * j + 72) 8 = 0 ∧
      rd (applyE ix db refresh.effs db (ix.key 2)).data (144 + 104 * j + 80) 8 = 0 ∧
      rd (applyE ix db refresh.effs db (ix.key 2)).data (144 + 104 * j + 96) 8 = 0 := by
  obtain ⟨-, -, -, -, s2, -⟩ := rf_checks ok
  intro j hj h0
  have A : rd (applyE ix db refresh.effs db (ix.key 2)).data (legOff j 0) 1 = _ :=
    rd_hit _ _ 2 (legOff j 0) 1 _ _ _ K (rf_lk0 j hj) (by simp only [legOff]; omega)
  have R := fun o (ho : o ≤ 96) v hlk => rf_leg ok o ho v hlk j hj
  simp only [legOff, Nat.add_zero] at A R h0 ⊢
  rw [A] at h0
  rw [R 72 (by decide) _ lk72, R 80 (by decide) _ lk80, R 96 (by decide) _ lk96]
  simp only [eval, evalC, sel, beq_iff_eq] at h0
  by_cases hs : eval ix db legIdx = j
  · by_cases hpr : evalC ix db probe = true
    · simp only [hs, hpr, if_true] at h0; simp only [hpr, Bool.true_eq_false, and_false, if_false]
      exact Cl j hj (by simpa [eval, rd1_mod] using h0)
    · simp only [Bool.not_eq_true] at hpr
      simp only [hs, hpr, if_true, Bool.false_eq_true, if_false] at h0 ⊢
      by_cases hf : evalC ix db freed = true
      · simp [eval, hf]
      · simp only [hf, if_false, Bool.false_eq_true] at h0
        have := idx_active hs hj; simp only [legOff] at this
        rw [ev_leg hs hj] at h0; simp only [legOff, Nat.add_zero] at h0
        exact absurd (by have := rd_lt 1 (db (ix.key 2)).data (144 + 104 * j); simpa [Nat.mod_eq_of_lt this] using h0) this
  · simp only [hs, if_false, false_and] at h0 ⊢
    exact Cl j hj (by simpa [eval, rd1_mod] using h0)

/-- REFRESH KEEPS CLEAN (and the ledger) -/
theorem rf_LL {Wd : World} {ix : Ix} {db post : Db} (r : run Wd refresh ix db = .ok post) : LL ix.prog db → LL ix.prog post := by
  intro ⟨L, Cl⟩
  refine ⟨rf_step r L, ?_⟩
  obtain ⟨ok, -, hp⟩ := post_of_run r
  have e := hp rfl; subst e
  obtain ⟨h8, hd, s0, s1, s2, -⟩ := rf_checks ok
  have K := keysOkS ix refresh.effs [0, 1, 2] rf_idx (fun a ha b hb hab => nodup_ne hd (by simp at ha; omega) (by simp at hb; omega) hab) 2 (by simp)
  intro k hP
  by_cases e2 : k = ix.key 2
  · subst e2
    have pre : isPflA ix.prog (db (ix.key 2)) := by
      obtain ⟨a, b, c⟩ := hP
      refine ⟨(applyE_owner _ _ _ _ _).symm.trans a, (applyE_size _ _ _ _ _).symm.trans b, ?_⟩
      rw [← rd_miss _ _ 2 0 4 _ _ K rfl]; exact c
    exact rf_clean2 ok K (Cl _ pre)
  · have n0 : k ≠ ix.key 0 := fun e => by subst e; have := hP.2.1; rw [applyE_size] at this; omega
    have n1 : k ≠ ix.key 1 := fun e => by subst e; have := hP.2.1; rw [applyE_size] at this; omega
    rw [frameS ix db refresh.effs [0, 1, 2] rf_idx k fun i hi => by
      simp at hi; rcases hi with rfl | rfl | rfl <;> first | exact Ne.symm n0 | exact Ne.symm n1 | exact Ne.symm e2] at hP ⊢
    exact Cl k hP

/-- another program's step keeps Clean -/
theorem clean_rule {p q : Key} {d d' : Db} (h : OwnRule q d d') (hq : q ≠ p) : Clean p d → Clean p d' := by
  intro L k ⟨a, b, c⟩
  by_cases ho : (d k).owner = p
  · obtain ⟨_, e⟩ := h.keep hq ho; rw [e] at b c ⊢; exact L k ⟨ho, b, c⟩
  · have := rd_zero (h.newly a ho) 4 0; rw [this] at c; simp [PFL] at c

/-- TRADE KEEPS THE LEDGER (modes 0 / 1; the others fail) -/
theorem tr_LL {Wd : World} {ix : Ix} {db post : Db} (r : tr11 Wd ix db = .ok post) : LL ix.prog db → LL ix.prog post := by
  unfold tr11 trWith at r
  obtain ⟨d0, r0, r⟩ := bind_ok r
  obtain ⟨ok, e0⟩ := run_eff r0 rfl
  have e0' : d0 = db := by rw [e0]; rfl
  have g := fun c e (m : (c, e) ∈ Tr11.head.checks) => ok _ m
  have hk := k5_of (g _ _ (by simp [Tr11.head] : (C.nodup 5, E_ALIAS) ∈ Tr11.head.checks))
  have z0 := g _ _ (by simp [Tr11.head] : (C.eq (dlen 0) (lit 136), E_ACCDATA) ∈ Tr11.head.checks)
  have z1 := g _ _ (by simp [Tr11.head] : (C.eq (dlen 1) (lit 464), E_ACCDATA) ∈ Tr11.head.checks)
  have z2 := g _ _ (by simp [Tr11.head] : (C.eq (dlen 2) (lit 976), E_ACCDATA) ∈ Tr11.head.checks)
  have z4 := g _ _ (by simp [Tr11.head] : (C.eq (dlen 4) (lit 976), E_ACCDATA) ∈ Tr11.head.checks)
  simp only [evalC, eval, beq_iff_eq] at z0 z1 z2 z4
  intro L
  have i : I ix d0 := by rw [e0']; exact ⟨L, by omega, by omega⟩
  rw [← e0'] at z2 z4
  split at r
  · exact (open_I hk r i).1
  · split at r
    · exact (close_I hk z2 z4 r i).1
    · cases r

theorem coreLT_ok {Wd : World} {ix : Ix} {db post : Db} (h : coreLT Wd ix db = .ok post) :
    run Wd refresh ix db = .ok post ∨ tr11 Wd ix db = .ok post := by
  unfold coreLT at h; split at h
  · cases h
  · split at h
    · exact .inl h
    · exact .inr h
    · cases h

/-- THE HEADER LEDGER ON EVERY TRACE OF REFRESH + TRADE (and every other program) -/
theorem ledger_traceT (Wd : World) (p : Key) : ∀ db post, LL p db → Reach Wd p (coreLT Wd) db post → LL p post := by
  intro db post L R
  induction R with
  | refl => exact L
  | @own _ _ ix _ hp hr ih => subst hp; rcases coreLT_ok hr with h | h; exact rf_LL h ih; exact tr_LL h ih
  | @other _ _ q ix _ hq hr ih =>
    exact ⟨ledger_rule ((Wd q).2 _ _ _ hr) hq ih.1, clean_rule ((Wd q).2 _ _ _ hr) hq ih.2⟩

end trace

end Proofs
