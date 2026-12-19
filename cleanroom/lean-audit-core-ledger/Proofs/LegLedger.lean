import Audit.Ledger
import Proofs.Run
/-! THE HEADER LEDGER over RefreshLeg (op 10) and every other program. -/
namespace Proofs
open Svm Impl Audit Impl.Rf V C

set_option maxRecDepth 20000

attribute [local irreducible] Svm.rd Svm.mulDiv

/-- one slot of eight changes: the sum moves by the slot's change -/
theorem sum_upd (f f' : Nat → Nat) (n : Nat) : ∀ m, n < m → (∀ j < m, j ≠ n → f' j = f j) →
    ((List.range m).map f').sum + f n = ((List.range m).map f).sum + f' n
  | 0, h, _ => absurd h (by omega)
  | m + 1, h, hj => by
    simp only [List.range_succ, List.map_append, List.sum_append, List.map_cons, List.map_nil, List.sum_cons, List.sum_nil]
    by_cases e : n = m
    · subst e
      have : ((List.range n).map f').sum = ((List.range n).map f).sum := by
        congr 1; exact List.map_congr_left fun j hj' => hj j (by simp at hj'; omega) (by simp at hj'; omega)
      omega
    · have := sum_upd f f' n m (by omega) fun j hj' hne => hj j (by omega) hne
      rw [hj m (by omega) (Ne.symm e)]; omega

theorem range8 : List.range 8 = [0, 1, 2, 3, 4, 5, 6, 7] := rfl

/-- the found leg's fields read at its slot -/
theorem ev_leg {ix : Ix} {db : Db} {n : Nat} (hn : eval ix db legIdx = n) (h8 : n < 8) (o w : Nat) :
    eval ix db (leg o w) = rd (db (ix.key 2)).data (legOff n o) w := by
  simp only [leg, range8, List.foldr, eval, evalC, sel, hn, beq_iff_eq]
  rcases n with _ | _ | _ | _ | _ | _ | _ | _ | n <;> simp <;> omega

theorem rf_idx : ∀ e ∈ refresh.effs, e.idx ∈ [0, 1, 2] := by decide +kernel

/-- a check on the settle path, read when not probing -/
theorem st_get {ix : Ix} {db : Db} {c : C} (h : evalC ix db (st c) = true) (hp : evalC ix db probe = false) : evalC ix db c = true := by
  simp only [st, wh, evalC, hp] at h; simpa using h

/-- the checks the ledger needs -/
theorem rf_checks {ix : Ix} {db : Db} (ok : Ok ix db refresh.checks) :
    eval ix db legIdx < 8 ∧ evalC ix db (.nodup 3) = true ∧ (db (ix.key 0)).data.size = 136 ∧ (db (ix.key 1)).data.size = 464 ∧
    (db (ix.key 2)).data.size = 976 ∧
    (evalC ix db probe = false →
      eval ix db (keep F_mm (leg 72 8)) + eval ix db mmN < W64 ∧ eval ix db (keep F_im (leg 80 8)) + eval ix db imN < W64 ∧
      (evalC ix db (lp (pos c133)) = true → eval ix db c133 ≤ eval ix db (u64 2 F_lockedMm)) ∧
      (evalC ix db down = true → eval ix db c115d ≤ eval ix db flock1) ∧
      (evalC ix db upC = true → eval ix db flock1 + eval ix db c113u < W64)) := by
  have g := fun c e (m : (c, e) ∈ refresh.checks) => ok _ m
  have h8 := g _ _ (by simp [refresh] : (lt legIdx (lit 8), 125) ∈ refresh.checks)
  have hd := g _ _ (by simp [refresh] : (nodup 3, E_ALIAS) ∈ refresh.checks)
  have s0 := g _ _ (by simp [refresh] : (C.eq (dlen 0) (lit 136), E_ACCDATA) ∈ refresh.checks)
  have s1 := g _ _ (by simp [refresh] : (C.eq (dlen 1) (lit 464), E_ACCDATA) ∈ refresh.checks)
  have s2 := g _ _ (by simp [refresh] : (C.eq (dlen 2) (lit 976), E_ACCDATA) ∈ refresh.checks)
  have k1 := g _ _ (by simp [refresh] : (st (noCarry (keep F_mm (leg 72 8)) mmN), E_OVERFLOW) ∈ refresh.checks)
  have k2 := g _ _ (by simp [refresh] : (st (noCarry (keep F_im (leg 80 8)) imN), E_OVERFLOW) ∈ refresh.checks)
  have k3 := g _ _ (by simp [refresh] : (st (wh (lp (pos c133)) (.le c133 (u64 2 F_lockedMm))), E_OVERFLOW) ∈ refresh.checks)
  have k4 := g _ _ (by simp [refresh] : (st (wh down (.le c115d flock1)), E_OVERFLOW) ∈ refresh.checks)
  have k5 := g _ _ (by simp [refresh] : (st (wh upC (noCarry flock1 c113u)), E_OVERFLOW) ∈ refresh.checks)
  simp only [lt, evalC, eval, Bool.not_eq_true', decide_eq_false_iff_not, Nat.not_le, beq_iff_eq] at h8 s0 s1 s2
  refine ⟨by have := of_decide_eq_false h8; omega, hd, s0, s1, s2, fun hp => ⟨?_, ?_, fun h => ?_, fun h => ?_, fun h => ?_⟩⟩
  · simpa [evalC] using st_get k1 hp
  · simpa [evalC] using st_get k2 hp
  · have := st_get k3 hp; simp only [wh, evalC, h] at this; simpa using this
  · have := st_get k4 hp; simp only [wh, evalC, h] at this; simpa using this
  · have := st_get k5 hp; simp only [wh, evalC, h] at this; simpa using this

theorem mod8 {x : Nat} (h : x < W64) : x % 256 ^ 8 = x := Nat.mod_eq_of_lt (by simpa [W64] using h)

/-- a leg slot after the run: the found slot takes `v` (settle) or keeps its value (probe), the others keep theirs -/
theorem rf_leg {ix : Ix} {db : Db} (ok : Ok ix db refresh.checks) (o : Nat) (ho : o ≤ 96) (v : V)
    (hlk : ∀ j < 8, lk 2 (legOff j o) 8 refresh.effs = .hit (V.ite (sel j) (V.ite probe (fld 2 (legOff j o) 8) v) (fld 2 (legOff j o) 8)))
    (j : Nat) (hj : j < 8) :
    rd (applyE ix db refresh.effs db (ix.key 2)).data (legOff j o) 8 =
      if eval ix db legIdx = j ∧ evalC ix db probe = false then eval ix db v % W64 else rd (db (ix.key 2)).data (legOff j o) 8 := by
  obtain ⟨-, hd, -, -, s2, -⟩ := rf_checks ok
  have K := keysOkS ix refresh.effs [0, 1, 2] rf_idx (fun a ha b hb hab => nodup_ne hd (by simp at ha; omega) (by simp at hb; omega) hab) 2 (by simp)
  rw [rd_hit _ _ 2 (legOff j o) 8 _ _ _ K (hlk j hj) (by simp only [legOff]; omega)]
  have hr := rd8 (db (ix.key 2)).data (legOff j o)
  simp only [eval, evalC, sel, beq_iff_eq, u64]
  by_cases e : eval ix db legIdx = j <;> by_cases hp : evalC ix db probe = true <;> simp [e, hp, mod8 hr] <;> simp [W64]

theorem rf_hdr {ix : Ix} {db : Db} (ok : Ok ix db refresh.checks) (o : Nat) (v : V)
    (hlk : lk 2 o 8 refresh.effs = .hit (V.ite probe (u64 2 o) v)) (ho : o + 8 ≤ 976) :
    rd (applyE ix db refresh.effs db (ix.key 2)).data o 8 =
      if evalC ix db probe = false then eval ix db v % W64 else rd (db (ix.key 2)).data o 8 := by
  obtain ⟨-, hd, -, -, s2, -⟩ := rf_checks ok
  have K := keysOkS ix refresh.effs [0, 1, 2] rf_idx (fun a ha b hb hab => nodup_ne hd (by simp at ha; omega) (by simp at hb; omega) hab) 2 (by simp)
  rw [rd_hit _ _ 2 o 8 _ _ _ K hlk (by omega)]
  have hr := rd8 (db (ix.key 2)).data o
  simp only [eval, u64]
  by_cases hp : evalC ix db probe = true <;> simp [hp, mod8 hr] <;> simp [W64]

/-- the header field follows its 8 legs when one slot changes by the header's change -/
theorem ledger_field (f f' : Nat → Nat) (n y H H' : Nat) (hn : n < 8) (hf : ∀ j < 8, f' j = if n = j then y else f j)
    (hH : H = ((List.range 8).map f).sum) (hH' : H' + f n = H + y) : H' = ((List.range 8).map f').sum := by
  have := sum_upd f f' n 8 hn fun j hj hne => by rw [hf j hj, if_neg (Ne.symm hne)]
  rw [hf n hn, if_pos rfl] at this; omega

theorem slot_le (f : Nat → Nat) (n : Nat) (hn : n < 8) : f n ≤ ((List.range 8).map f).sum := by
  have := sum_upd f (fun j => if j = n then 0 else f j) n 8 hn fun j _ hne => by simp [hne]
  simp at this; omega

theorem ev_ite {ix : Ix} {db : Db} (c : C) (x y : V) :
    eval ix db (V.ite c x y) = if evalC ix db c = true then eval ix db x else eval ix db y := rfl

theorem ev_mn_le {ix : Ix} {db : Db} (a b : V) : eval ix db (mn a b) ≤ eval ix db b := by
  simp only [mn, eval, Impl.lt, evalC]
  by_cases h : eval ix db b ≤ eval ix db a <;> simp [h] <;> omega

/-- a freed leg had no position: its new margins and lock are 0 -/
theorem freed_zero {ix : Ix} {db : Db} (h : evalC ix db freed = true) :
    eval ix db mmN = 0 ∧ eval ix db imN = 0 ∧ eval ix db lock2 = 0 := by
  simp only [freed, evalC, Bool.and_eq_true, beq_iff_eq, eval] at h
  obtain ⟨-, ⟨hs, -⟩, -, hl⟩ := h
  have ho : evalC ix db opn = false := by simp [opn, evalC, Impl.ne, hs, eval]
  have he : eval ix db eff = 0 := by simp [eff, eval, ho]
  refine ⟨?_, ?_, hl⟩ <;> simp [mmN, imN, marg, marg0, eval, evalC, ho, he]

/-- lockedMm: the firewall and the rebalance move the header and the leg by the same amount -/
theorem lock_step {ix : Ix} {db : Db} (a F : Nat) (ha : eval ix db (leg 96 8) = a) (hF : eval ix db (u64 2 F_lockedMm) = F)
    (haF : a ≤ F) (hFw : F < W64)
    (k3 : evalC ix db (lp (pos c133)) = true → eval ix db c133 ≤ F)
    (k4 : evalC ix db down = true → eval ix db c115d ≤ eval ix db flock1)
    (k5 : evalC ix db upC = true → eval ix db flock1 + eval ix db c113u < W64) :
    eval ix db flock2 + a = F + eval ix db lock2 ∧ eval ix db flock2 < W64 ∧ eval ix db lock2 < W64 := by
  have hc : eval ix db c133 ≤ a := ha ▸ ev_mn_le _ _
  have L1 : eval ix db flock1 + a = F + eval ix db lock1 ∧ eval ix db lock1 ≤ eval ix db flock1 ∧ eval ix db flock1 < W64 := by
    simp only [flock1, lock1, ev_ite]
    by_cases h : evalC ix db (lp (pos c133)) = true
    · have := k3 h; rw [if_pos h, if_pos h]
      rw [ev_sub (by rw [hF]; omega) (by rw [hF]; omega), ev_sub (by rw [ha]; omega) (by rw [ha]; omega), ha, hF]; omega
    · rw [if_neg h, if_neg h, ha, hF]; omega
  obtain ⟨e1, l1, w1⟩ := L1
  simp only [flock2, lock2, ev_ite]
  by_cases hd : evalC ix db down = true
  · have h4 := k4 hd; rw [if_pos hd, if_pos hd]
    have hd' := hd; simp only [down, Impl.lt, evalC] at hd'
    have hlt : eval ix db mmN < eval ix db lock1 := by simp at hd'; omega
    have e115 : eval ix db c115d = eval ix db lock1 - eval ix db mmN := by
      simp only [c115d]; exact ev_sub (by omega) (by omega)
    rw [ev_sub h4 w1, e115]; omega
  · rw [if_neg hd, if_neg hd]
    by_cases hu : evalC ix db upC = true
    · have h5 := k5 hu; rw [if_pos hu, if_pos hu, ev_add h5, ev_add (by omega)]; omega
    · rw [if_neg hu, if_neg hu]; omega

set_option maxHeartbeats 4000000 in
theorem lk72 : ∀ j < 8, lk 2 (legOff j 72) 8 refresh.effs =
    .hit (V.ite (sel j) (V.ite probe (fld 2 (legOff j 72) 8) (.ite freed (lit 0) mmN)) (fld 2 (legOff j 72) 8)) := by
  intro j hj; rcases j with _ | _ | _ | _ | _ | _ | _ | _ | j <;> first | rfl | omega
set_option maxHeartbeats 4000000 in
theorem lk80 : ∀ j < 8, lk 2 (legOff j 80) 8 refresh.effs =
    .hit (V.ite (sel j) (V.ite probe (fld 2 (legOff j 80) 8) (.ite freed (lit 0) imN)) (fld 2 (legOff j 80) 8)) := by
  intro j hj; rcases j with _ | _ | _ | _ | _ | _ | _ | _ | j <;> first | rfl | omega
set_option maxHeartbeats 4000000 in
theorem lk96 : ∀ j < 8, lk 2 (legOff j 96) 8 refresh.effs =
    .hit (V.ite (sel j) (V.ite probe (fld 2 (legOff j 96) 8) (.ite freed (lit 0) lock2)) (fld 2 (legOff j 96) 8)) := by
  intro j hj; rcases j with _ | _ | _ | _ | _ | _ | _ | _ | j <;> first | rfl | omega

/-- the post-state of a passing refresh -/
abbrev rpost (ix : Ix) (db : Db) : Acct := applyE ix db refresh.effs db (ix.key 2)
abbrev rsum (a : Acct) (o : Nat) : Nat := ((List.range 8).map fun j => rd a.data (144 + 104 * j + o) 8).sum

/-- the found slot's new value is its margin / lock (a freed leg's are 0) -/
theorem freed_val {ix : Ix} {db : Db} (v : V) (hv : evalC ix db freed = true → eval ix db v = 0) :
    eval ix db (.ite freed (lit 0) v) = eval ix db v := by
  simp only [ev_ite]; split
  · next h => rw [hv h]; rfl
  · rfl

/-- settle path, one margin header field (@`H`, legs @`o`, new value `nv`, header term `keep + nv`) -/
theorem rf_marg {ix : Ix} {db : Db} (ok : Ok ix db refresh.checks) (hp : evalC ix db probe = false)
    (o H F : Nat) (nv : V) (hF : F = H) (ho : o ≤ 96) (hH : H + 8 ≤ 976)
    (hlk : ∀ j < 8, lk 2 (legOff j o) 8 refresh.effs = .hit (V.ite (sel j) (V.ite probe (fld 2 (legOff j o) 8) (.ite freed (lit 0) nv)) (fld 2 (legOff j o) 8)))
    (hlkH : lk 2 H 8 refresh.effs = .hit (V.ite probe (u64 2 H) (.add (keep F (leg o 8)) nv)))
    (hz : evalC ix db freed = true → eval ix db nv = 0)
    (hc : eval ix db (keep F (leg o 8)) + eval ix db nv < W64)
    (L : rd (db (ix.key 2)).data H 8 = rsum (db (ix.key 2)) o) : rd (rpost ix db).data H 8 = rsum (rpost ix db) o := by
  subst hF
  obtain ⟨h8, -⟩ := rf_checks ok
  generalize hn : eval ix db legIdx = n at h8
  have R := rf_leg ok o ho _ hlk; have Hd := rf_hdr ok F _ hlkH hH
  rw [hn] at R; simp only [hp, and_true, if_true, freed_val nv hz] at R Hd
  have el := ev_leg hn h8 o 8
  have hsl := slot_le (fun j => rd (db (ix.key 2)).data (legOff j o) 8) n h8
  simp only [legOff, rsum] at R el hsl L ⊢
  have hle : eval ix db (leg o 8) ≤ eval ix db (u64 2 F) := by rw [el]; show _ ≤ rd _ F 8; omega
  have hk : eval ix db (keep F (leg o 8)) = rd (db (ix.key 2)).data F 8 - rd (db (ix.key 2)).data (144 + 104 * n + o) 8 := by
    simp only [keep, ev_ite]
    rw [if_pos (show evalC ix db (le (leg o 8) (u64 2 F)) = true from decide_eq_true hle), ev_sub hle (rd8 _ _), el]; rfl
  have := hc; rw [hk] at this
  refine ledger_field (fun j => rd (db (ix.key 2)).data (144 + 104 * j + o) 8) _ n (eval ix db nv % W64) _ _ h8
    (fun j hj => R j hj) L ?_
  rw [Hd, ev_add hc, hk, mod_small (by omega), mod_small (by omega)]; omega

/-- settle path, the locked header field -/
theorem rf_lock {ix : Ix} {db : Db} (ok : Ok ix db refresh.checks) (hp : evalC ix db probe = false)
    (L : rd (db (ix.key 2)).data 16 8 = rsum (db (ix.key 2)) 96) : rd (rpost ix db).data 16 8 = rsum (rpost ix db) 96 := by
  obtain ⟨h8, -, -, -, -, hc⟩ := rf_checks ok
  obtain ⟨-, -, k3, k4, k5⟩ := hc hp
  generalize hn : eval ix db legIdx = n at h8
  have R := rf_leg ok 96 (by decide) _ lk96; have Hd := rf_hdr ok 16 flock2 rfl (by decide)
  rw [hn] at R; simp only [hp, and_true, if_true, freed_val lock2 fun h => (freed_zero h).2.2] at R Hd
  have el := ev_leg hn h8 96 8
  have hsl := slot_le (fun j => rd (db (ix.key 2)).data (legOff j 96) 8) n h8
  simp only [legOff, rsum] at R el hsl L ⊢
  have LS := lock_step _ (rd (db (ix.key 2)).data 16 8) el (by simp [u64, eval, F_lockedMm]) (by omega) (rd8 _ _) k3 k4 k5
  refine ledger_field (fun j => rd (db (ix.key 2)).data (144 + 104 * j + 96) 8) _ n (eval ix db lock2 % W64) _ _ h8
    (fun j hj => R j hj) L ?_
  rw [Hd, mod_small LS.2.1, mod_small LS.2.2]; exact LS.1

/-- the probe path writes no ledger field -/
theorem rf_probe {ix : Ix} {db : Db} (ok : Ok ix db refresh.checks) (hp : evalC ix db probe = true) (H o : Nat) (ho : o ≤ 96)
    (hH : H + 8 ≤ 976) (nv hv : V)
    (hlk : ∀ j < 8, lk 2 (legOff j o) 8 refresh.effs = .hit (V.ite (sel j) (V.ite probe (fld 2 (legOff j o) 8) nv) (fld 2 (legOff j o) 8)))
    (hlkH : lk 2 H 8 refresh.effs = .hit (V.ite probe (u64 2 H) hv))
    (L : rd (db (ix.key 2)).data H 8 = rsum (db (ix.key 2)) o) : rd (rpost ix db).data H 8 = rsum (rpost ix db) o := by
  have R := rf_leg ok o ho _ hlk; have Hd := rf_hdr ok H _ hlkH hH
  simp only [hp, Bool.true_eq_false, and_false, if_false, ite_false] at R Hd
  simp only [rsum] at L ⊢; rw [Hd, L]; congr 1; exact List.map_congr_left fun j hj => (R j (List.mem_range.1 hj)).symm

/-- REFRESH KEEPS THE LEDGER -/
theorem rf_step {Wd : World} {ix : Ix} {db post : Db} (r : run Wd refresh ix db = .ok post) :
    LegLedger ix.prog db → LegLedger ix.prog post := by
  obtain ⟨ok, -, hp⟩ := post_of_run r
  have e := hp rfl; subst e
  obtain ⟨h8, hd, s0, s1, s2, hc⟩ := rf_checks ok
  intro L k hk
  by_cases e2 : k = ix.key 2
  · subst e2
    have K := keysOkS ix refresh.effs [0, 1, 2] rf_idx (fun a ha b hb hab => nodup_ne hd (by simp at ha; omega) (by simp at hb; omega) hab) 2 (by simp)
    have pre : isPflA ix.prog (db (ix.key 2)) := by
      obtain ⟨a, b, c⟩ := hk
      refine ⟨(applyE_owner _ _ _ _ _).symm.trans a, (applyE_size _ _ _ _ _).symm.trans b, ?_⟩
      rw [← rd_miss _ _ 2 0 4 _ _ K rfl]; exact c
    obtain ⟨Lm, Li, Ll⟩ := L _ pre
    simp only [u64At, legSum] at Lm Li Ll ⊢
    by_cases hpr : evalC ix db probe = false
    · obtain ⟨k1, k2, -⟩ := hc hpr
      exact ⟨rf_marg ok hpr 72 96 F_mm mmN rfl (by decide) (by decide) lk72 rfl (fun h => (freed_zero h).1) k1 Lm,
        rf_marg ok hpr 80 104 F_im imN rfl (by decide) (by decide) lk80 rfl (fun h => (freed_zero h).2.1) k2 Li, rf_lock ok hpr Ll⟩
    · simp only [Bool.not_eq_false] at hpr
      exact ⟨rf_probe ok hpr 96 72 (by decide) (by decide) _ _ lk72 rfl Lm, rf_probe ok hpr 104 80 (by decide) (by decide) _ _ lk80 rfl Li,
        rf_probe ok hpr 16 96 (by decide) (by decide) _ _ lk96 rfl Ll⟩
  · have n0 : k ≠ ix.key 0 := fun e => by subst e; have := hk.2.1; rw [applyE_size] at this; omega
    have n1 : k ≠ ix.key 1 := fun e => by subst e; have := hk.2.1; rw [applyE_size] at this; omega
    rw [frameS ix db refresh.effs [0, 1, 2] rf_idx k fun i hi => by
      simp at hi; rcases hi with rfl | rfl | rfl <;> first | exact Ne.symm n0 | exact Ne.symm n1 | exact Ne.symm e2] at hk ⊢
    exact L k hk

theorem coreL_ok {Wd : World} {ix : Ix} {db post : Db} (h : coreL Wd ix db = .ok post) : run Wd refresh ix db = .ok post := by
  unfold coreL at h; split at h
  · cases h
  · split at h
    · exact h
    · cases h

/-- another program's step keeps the ledger: it cannot touch a portfolio's bytes, and an account it hands over is zeroed -/
theorem ledger_rule {p q : Key} {d d' : Db} (h : OwnRule q d d') (hq : q ≠ p) : LegLedger p d → LegLedger p d' := by
  intro L k ⟨a, b, c⟩
  by_cases ho : (d k).owner = p
  · obtain ⟨_, e⟩ := h.keep hq ho; rw [e] at b c; simp only [u64At, legSum, e]; exact L k ⟨ho, b, c⟩
  · have := rd_zero (h.newly a ho) 4 0; rw [this] at c; simp [PFL] at c

/-- THE HEADER LEDGER ON EVERY TRACE -/
theorem ledger_trace (Wd : World) (p : Key) : LedgerTrace Wd p := by
  intro db post L R
  induction R with
  | refl => exact L
  | @own _ _ ix _ hp hr ih => subst hp; exact rf_step (coreL_ok hr) ih
  | @other _ _ q ix _ hq hr ih => exact ledger_rule ((Wd q).2 _ _ _ hr) hq ih

end Proofs
