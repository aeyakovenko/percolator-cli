import Proofs.Cap
import Proofs.NonLin
/-! FAITHFUL op 7: the per-leg margin decode (Core's expM: ADL quantity, ceil-ceil, dust, floor) and initial margin at
the current marks, given the header ledger. -/
namespace Proofs
open Svm Impl Audit W7

theorem ev_mdc {ix : Ix} {db : Db} {a b c : V} (h : evalC ix db (.mdcFits a b c) = true) :
    eval ix db (.mulDivC a b c) = mulDivC (eval ix db a) (eval ix db b) (eval ix db c) := by
  simp only [evalC, decide_eq_true_eq] at h; simp only [eval]; exact mod_small h

theorem eff_dec {ix : Ix} {db : Db} {j : Nat} (h : evalC ix db (effOk j) = true) :
    eval ix db (eff j) = effN (eval ix db (rawB j)) (eval ix db (oi j)) (eval ix db (raw j)) := by
  simp only [effOk, evalC, Bool.or_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  unfold eff effN; conv => lhs; unfold eval
  simp only [evalC, beq_iff_eq, decide_eq_true_eq]
  by_cases r0 : eval ix db (raw j) = eval ix db (V.lit 0)
  · simp only [r0, if_true]; rfl
  · have r0' : ¬ eval ix db (raw j) = 0 := r0
    rw [if_neg r0, if_neg r0']; conv => lhs; unfold eval
    simp only [evalC, decide_eq_true_eq]; split
    · rfl
    · next hl => rw [ev_mdc (by simpa [evalC, hl, r0] using h)]

theorem mreq_dec {ix : Ix} {db : Db} {j : Nat} {bps : V} (h : evalC ix db (mreqOk j bps) = true) :
    eval ix db (mreq j bps) = mreqN (eval ix db (eff j)) (eval ix db (mf j 80)) (eval ix db bps) := by
  unfold mreq mreqN; conv => lhs; unfold eval
  simp only [evalC, beq_iff_eq]
  by_cases e0 : eval ix db (eff j) = eval ix db (V.lit 0)
  · simp only [e0, if_true]; rfl
  · have e0' : ¬ eval ix db (eff j) = 0 := e0
    rw [if_neg e0, if_neg e0']
    simp only [mreqOk, evalC, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq] at h
    have h' := h.resolve_left e0
    rw [ev_mdc h'.2, ev_mdc h'.1]; rfl

theorem dust_dec {ix : Ix} {db : Db} {j : Nat} :
    eval ix db (dust j) = dustN (eval ix db (eff j)) (eval ix db (oi j)) (eval ix db (raw j)) := by
  unfold dust dustN; conv => lhs; unfold eval
  simp only [evalC, Bool.or_eq_true, beq_iff_eq, decide_eq_true_eq]
  have e1 : eval ix db (eff j) < W64 := by
    unfold eff; simp only [eval]; split
    · simp [W64]
    · split
      · exact ev_u64 _ _ _ _
      · exact Nat.mod_lt _ (by simp [W64])
  split
  · next hc => rw [if_pos (by simpa [eval] using hc)]; rfl
  · next hc =>
    have hc' : ¬ (eval ix db (raw j) = 0 ∨ eval ix db (raw j) ≤ eval ix db (oi j) ∨ eval ix db (eff j) = 0) := by simpa [eval] using hc
    rw [if_neg hc']
    have e0 : 1 ≤ eval ix db (eff j) := by omega
    have hs : eval ix db (.sub (eff j) (V.lit 1)) = eval ix db (eff j) - 1 := ev_sub (by simp [eval]; omega) e1
    have hm : eval ix db (.mulDiv (.sub (eff j) (V.lit 1)) (V.lit 1) (V.lit 2000000)) = (eval ix db (eff j) - 1) / 2000000 :=
      by rw [ev_md (by show mulDiv (eval ix db (.sub (eff j) (V.lit 1))) 1 2000000 < W64; rw [hs]; simp only [mulDiv, Nat.mul_one]; omega), hs]; show (eval ix db (eff j) - 1) * 1 / 2000000 = _; rw [Nat.mul_one]
    rw [ev_add (by rw [hm]; show (eval ix db (eff j) - 1) / 2000000 + 1 < W64; omega), hm]; rfl

theorem marg_dec {ix : Ix} {db : Db} {j : Nat} {bps : V} (h : evalC ix db (margOk j bps) = true) :
    eval ix db (marg j bps) = margN (eval ix db (eff j)) (eval ix db (oi j)) (eval ix db (raw j)) (eval ix db (mf j 80))
      (eval ix db bps) (eval ix db (mf j 296)) := by
  unfold marg margN; conv => lhs; unfold eval
  simp only [evalC, beq_iff_eq]
  by_cases e0 : eval ix db (eff j) = eval ix db (V.lit 0)
  · simp only [e0, if_true]; rfl
  · have e0' : ¬ eval ix db (eff j) = 0 := e0
    rw [if_neg e0, if_neg e0']
    simp only [margOk, evalC, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq] at h
    have h' := h.resolve_left e0
    have nc : eval ix db (mreq j bps) + eval ix db (dust j) < W64 := by simpa [evalC] using h'.2
    have hq := mreq_dec (j := j) (bps := bps) (by simpa [evalC] using h'.1)
    conv => lhs; unfold eval
    simp only [lt, evalC, Bool.not_eq_true', decide_eq_false_iff_not, Nat.not_le]
    rw [ev_add nc, hq, dust_dec]

theorem expM_dec {ix : Ix} {db : Db} {j : Nat} {bps : V} (h : evalC ix db (expMOk j bps) = true) :
    eval ix db (expM j bps) = expMN (eval ix db (rawB j)) (eval ix db (oi j)) (eval ix db (raw j)) (eval ix db (mf j 80))
      (eval ix db bps) (eval ix db (mf j 296)) := by
  simp only [expMOk, evalC, Bool.and_eq_true] at h
  unfold expM expMN; conv => lhs; unfold eval
  simp only [lt, evalC, Bool.and_eq_true, Bool.not_eq_true', decide_eq_false_iff_not, Nat.not_le]
  rw [marg_dec h.2, eff_dec h.1]
  simp only [show eval ix db (V.lit 0) = 0 from rfl]

theorem rd_ite (d : ByteArray) (c : Prop) [Decidable c] (a b : Nat) : rd d (if c then a else b) 8 = if c then rd d a 8 else rd d b 8 := by
  split <;> rfl

/-- one open leg, read: its cached IM is Core's expM at its market's current mark -/
theorem leg_im {ix : Ix} {db : Db} {j : Nat} (hl : legLive (db (ix.key 1)) j)
    (hok : evalC ix db (wh (live j) (expMOk j (mf j 128))) = true)
    (heq : evalC ix db (wh (live j) (.eq (lf j 80 8) (expM j (mf j 128)))) = true) :
    u64At (db (ix.key 1)) (Audit.legB j + 80) = legReq db (db (ix.key 1)) j 128 := by
  have lv : evalC ix db (live j) = true := by
    simp only [live, ne, lf, evalC, eval, Bool.and_eq_true, Bool.not_eq_true', beq_eq_false_iff_ne]; exact hl
  have wh_of : ∀ {c : C}, evalC ix db (wh (live j) c) = true → evalC ix db c = true := fun {c} h => by
    rw [show evalC ix db (wh (live j) c) = (!evalC ix db (live j) || evalC ix db c) from rfl, lv, Bool.not_true, Bool.false_or] at h
    exact h
  have hok' := wh_of hok
  have heq' : eval ix db (lf j 80 8) = eval ix db (expM j (mf j 128)) := by
    have := wh_of heq; exact beq_iff_eq.1 this
  rw [expM_dec hok'] at heq'
  have side : ∀ a b : Nat, eval ix db (.ite (isL j) (mf j a) (mf j b))
      = rd (legMkt db (db (ix.key 1)) j).data (if rd (db (ix.key 1)).data (Audit.legB j + 1) 1 = 1 then a else b) 8 := by
    intro a b
    show (if evalC ix db (isL j) = true then eval ix db (mf j a) else eval ix db (mf j b)) = _
    have ev : evalC ix db (isL j) = (rd (db (ix.key 1)).data (Audit.legB j + 1) 1 == 1) := rfl
    by_cases h : rd (db (ix.key 1)).data (Audit.legB j + 1) 1 = 1
    · rw [ev, if_pos (by simp [h]), if_pos h]; rfl
    · rw [ev, if_neg (by simp [h]), if_neg h]; rfl
  have e1 : eval ix db (lf j 80 8) = u64At (db (ix.key 1)) (Audit.legB j + 80) := rfl
  have e2 : eval ix db (rawB j) = u64At (db (ix.key 1)) (Audit.legB j + 48) := rfl
  have e3 : ∀ o, eval ix db (mf j o) = u64At (legMkt db (db (ix.key 1)) j) o := fun o => rfl
  rw [oi, raw, side, side, e1, e2, e3, e3, e3] at heq'
  rw [heq']; rfl

theorem w7_effs : withdraw7.effs = withdraw7Effs := rfl
theorem w7_idx : ∀ e ∈ withdraw7.effs, e.idx = 0 ∨ e.idx = 1 := by rw [w7_effs]; simp [withdraw7Effs, E.idx]
theorem w7_idxS : ∀ e ∈ withdraw7.effs, e.idx ∈ [0, 1] := by rw [w7_effs]; simp [withdraw7Effs, E.idx]

theorem legC_mem {j : Nat} (hj : j < 8) {ce : C × Nat} (h : ce ∈ legC j) : ce ∈ withdraw7.checks := by
  have : j = 0 ∨ j = 1 ∨ j = 2 ∨ j = 3 ∨ j = 4 ∨ j = 5 ∨ j = 6 ∨ j = 7 := by omega
  rcases this with rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl <;> (unfold withdraw7; simp only [List.mem_append, h, true_or, or_true])

theorem sum8_congr {f g : Nat → Nat} (h : ∀ j < 8, f j = g j) : sum8 f = sum8 g := by
  unfold sum8; congr 1; exact List.map_congr_left fun j hj => h j (List.mem_range.1 hj)

/-- FAITHFUL op 7: with the header ledger, the open legs' IM at the current marks fits the capital left plus the lock -/
theorem w7_safe {W : World} {ix : Ix} {db post : Db} (r : run W withdraw7 ix db = .ok post) (HL : HeaderLedger (db (ix.key 1))) :
    imReq post (post (ix.key 1)) ≤ capOf (post (ix.key 1)) + u64At (post (ix.key 1)) 16 := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db withdraw7.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ withdraw7.checks) => ok (c, e) m
  have nd := g (c := .nodup 7) (e := E_ALIAS) (by simp [withdraw7])
  have k01 := nodup_ne nd (i := 0) (j := 1) (by decide) (by decide) (by decide)
  have ho0 := g (c := owned 0) (e := E_OWNER) (by simp [withdraw7])
  have hl0 := g (c := .eq (V.dlen 0) (V.lit 136)) (e := E_ACCDATA) (by simp [withdraw7])
  have ho1 := g (c := owned 1) (e := E_OWNER) (by simp [withdraw7])
  have hl1 := g (c := .eq (V.dlen 1) (V.lit 976)) (e := E_ACCDATA) (by simp [withdraw7])
  have ha1 : eval ix db amt ≤ eval ix db cap := of_decide_eq_true (g (c := .le amt cap) (e := E_FUNDS) (by simp [withdraw7]))
  have hnc : eval ix db (.sub cap amt) + eval ix db locked < W64 :=
    of_decide_eq_true (g (c := C.noCarry (.sub cap amt) locked) (e := E_OVERFLOW) (by simp [withdraw7]))
  have him : eval ix db (u64 1 104) ≤ eval ix db (.add (.sub cap amt) locked) :=
    of_decide_eq_true (g (c := .le (u64 1 104) (.add (.sub cap amt) locked)) (e := E_MARGIN) (by simp [withdraw7]))
  simp only [owned, evalC, eval, beq_iff_eq, BitVec.toNat_inj] at ho0 hl0 ho1 hl1
  rw [ev_add hnc, ev_sub ha1 (ev_u64 _ _ _ _)] at him
  have K1 := keysOk01 ix withdraw7.effs w7_idx k01 1 (.inr rfl)
  have A1 := acct_post hd.symm P ho1
  have r88 : capOf (post (ix.key 1)) = u64At (db (ix.key 1)) 88 - rd ix.data 1 8 := by
    simp only [capOf, u64At, A1.2]; rw [← hd, rd_hit _ _ 1 88 8 _ _ _ K1 rfl (by omega), ev_sub ha1 (ev_u64 _ _ _ _)]
    exact mod_small (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (rd8 _ _))
  have rl : ∀ o w, 96 ≤ o → rd (post (ix.key 1)).data o w = rd (db (ix.key 1)).data o w := by
    intro o w ho; simp only [A1.2]; rw [← hd]; exact rd_miss _ _ 1 o w _ _ K1 (by rw [w7_effs]; simp [withdraw7Effs, lk, lk1, show ¬ 88 = o by omega, show 88 + 8 ≤ o by omega])
  have r16 : u64At (post (ix.key 1)) 16 = u64At (db (ix.key 1)) 16 := by
    simp only [u64At, A1.2]; rw [← hd]; exact rd_miss _ _ 1 16 8 _ _ K1 (by rw [w7_effs]; simp [withdraw7Effs, lk, lk1])
  -- each open leg: unchanged, its market unchanged, its cached IM = expM at the current mark
  have per : ∀ j < 8, (if legLive (post (ix.key 1)) j then legReq post (post (ix.key 1)) j 128 else 0)
      = (if legLive (db (ix.key 1)) j then u64At (db (ix.key 1)) (Audit.legB j + 80) else 0) := by
    intro j hj
    have lb : ∀ o w, rd (post (ix.key 1)).data (Audit.legB j + o) w = rd (db (ix.key 1)).data (Audit.legB j + o) w :=
      fun o w => rl _ _ (by simp only [Audit.legB]; omega)
    have lv : legLive (post (ix.key 1)) j ↔ legLive (db (ix.key 1)) j := by
      have l0 := lb 0 1; simp only [Nat.add_zero] at l0; simp only [legLive]; rw [l0, lb 1 1]
    by_cases hlv : legLive (db (ix.key 1)) j
    · rw [if_pos (lv.2 hlv), if_pos hlv]
      have gm := fun {c : C} {e : Nat} (m : (c, e) ∈ legC j) => g (legC_mem hj m)
      have hok := gm (c := wh (live j) (expMOk j (mf j 128))) (e := E_OVERFLOW) (by simp [legC])
      have heq := gm (c := wh (live j) (.eq (lf j 80 8) (expM j (mf j 128)))) (e := E_STALELEG) (by simp [legC])
      have hko := gm (c := wh (live j) (.eq (.kowner (mk j)) V.prog)) (e := E_OWNER) (by simp [legC])
      have hkl := gm (c := wh (live j) (.eq (.klen (mk j)) (V.lit 464))) (e := E_ACCDATA) (by simp [legC])
      have lvb : evalC ix db (live j) = true := by
        simp only [live, ne, lf, evalC, eval, Bool.and_eq_true, Bool.not_eq_true', beq_eq_false_iff_ne]; exact hlv
      have whb : ∀ {c : C}, evalC ix db (wh (live j) c) = true → evalC ix db c = true := fun {c} h => by
        rw [show evalC ix db (wh (live j) c) = (!evalC ix db (live j) || evalC ix db c) from rfl, lvb, Bool.not_true, Bool.false_or] at h
        exact h
      have hko' : (db (keyOf (rd (db (ix.key 1)).data (Audit.legB j + 16) 32))).owner = ix.prog := by
        have := whb hko; simp only [evalC, eval, beq_iff_eq, BitVec.toNat_inj] at this; exact this
      have hkl : (db (keyOf (rd (db (ix.key 1)).data (Audit.legB j + 16) 32))).data.size = 464 := by
        have := whb hkl; simp only [evalC, eval, beq_iff_eq] at this; exact this
      -- the leg's market is a Core account of 464 bytes: neither the Dex (136) nor the portfolio (976); it is unchanged
      have mk01 : ∀ i ∈ [0, 1], ix.key i ≠ keyOf (rd (db (ix.key 1)).data (Audit.legB j + 16) 32) := by
        intro i hi e; simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
        rcases hi with rfl | rfl
        · rw [← e] at hkl; omega
        · rw [← e] at hkl; omega
      have um := untouched hd.symm P w7_idxS hko' mk01
      rw [leg_im hlv hok heq]
      simp only [legReq, legMkt, lb 16 32, lb 48 8, lb 1 1, u64At, markOf, um.2]
    · rw [if_neg (fun h => hlv (lv.1 h)), if_neg hlv]
  unfold imReq; rw [sum8_congr per, r88, r16]
  simp only [u64At, eval, cap, locked, u64, amt] at HL him ⊢
  unfold HeaderLedger at HL; simp only [u64At] at HL; omega

/-- FAITHFUL op 7: the books move exactly, owner-only, the books stay balanced -/
theorem w7_prom {W : World} {ix : Ix} {db post : Db} (r : run W withdraw7 ix db = .ok post) :
    u64At (post (ix.key 0)) 88 + u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104
      = u64At (db (ix.key 0)) 88 + u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 ∧
    (∀ k, isPflA ix.prog (db k) → (post k).data ≠ (db k).data → ix.signs (keyAt (db k) 56)) ∧
    (Books ix.prog db → Books ix.prog post) ∧ CapBoth ix.prog db post := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db withdraw7.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ withdraw7.checks) => ok (c, e) m
  have nd := g (c := .nodup 7) (e := E_ALIAS) (by simp [withdraw7])
  have k01 := nodup_ne nd (i := 0) (j := 1) (by decide) (by decide) (by decide)
  have hsz : 7 ≤ ix.keys.size := of_decide_eq_true (g (c := .nAccsGe 7) (e := E_KEYS) (by simp [withdraw7]))
  have hs : ix.signer.getD 2 false = true := g (c := .signer 2) (e := E_SIG) (by simp [withdraw7])
  have ho0 := g (c := owned 0) (e := E_OWNER) (by simp [withdraw7])
  have hl0 := g (c := .eq (V.dlen 0) (V.lit 136)) (e := E_ACCDATA) (by simp [withdraw7])
  have hm0 := g (c := magic 0 DEX) (e := E_MAGIC) (by simp [withdraw7])
  have ho1 := g (c := owned 1) (e := E_OWNER) (by simp [withdraw7])
  have hl1 := g (c := .eq (V.dlen 1) (V.lit 976)) (e := E_ACCDATA) (by simp [withdraw7])
  have hm1 := g (c := magic 1 PFL) (e := E_MAGIC) (by simp [withdraw7])
  have how := g (c := hasOne 1 56 2) (e := E_OWNERMM) (by simp [withdraw7])
  have ha2 : eval ix db amt ≤ eval ix db (u64 0 96) := of_decide_eq_true (g (c := .le amt (u64 0 96)) (e := E_OVERFLOW) (by simp [withdraw7]))
  have ha3 : eval ix db amt ≤ eval ix db (u64 0 88) := of_decide_eq_true (g (c := .le amt (u64 0 88)) (e := E_OVERFLOW) (by simp [withdraw7]))
  simp only [owned, magic, evalC, eval, beq_iff_eq, BitVec.toNat_inj] at ho0 hl0 hm0 ho1 hl1 hm1
  have K0 := keysOk01 ix withdraw7.effs w7_idx k01 0 (.inl rfl)
  have K1 := keysOk01 ix withdraw7.effs w7_idx k01 1 (.inr rfl)
  have A0 := acct_post hd.symm P ho0
  have A1 := acct_post hd.symm P ho1
  have d96 : u64At (post (ix.key 0)) 96 = u64At (db (ix.key 0)) 96 - rd ix.data 1 8 := by
    simp only [u64At, A0.2]; rw [← hd, rd_hit _ _ 0 96 8 _ _ _ K0 (by rw [w7_effs]; rfl) (by omega), ev_sub ha2 (ev_u64 _ _ _ _)]
    exact mod_small (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (rd8 _ _))
  have d88 : u64At (post (ix.key 0)) 88 = u64At (db (ix.key 0)) 88 - rd ix.data 1 8 := by
    simp only [u64At, A0.2]; rw [← hd, rd_hit _ _ 0 88 8 _ _ _ K0 (by rw [w7_effs]; rfl) (by omega), ev_sub ha3 (ev_u64 _ _ _ _)]
    exact mod_small (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (rd8 _ _))
  have d104 : u64At (post (ix.key 0)) 104 = u64At (db (ix.key 0)) 104 := by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_miss _ _ 0 104 8 _ _ K0 (by rw [w7_effs]; simp [withdraw7Effs, lk, lk1])
  have hb2 : rd ix.data 1 8 ≤ u64At (db (ix.key 0)) 96 := ha2
  have hb3 : rd ix.data 1 8 ≤ u64At (db (ix.key 0)) 88 := ha3
  have ha1 : eval ix db amt ≤ eval ix db cap := of_decide_eq_true (g (c := .le amt cap) (e := E_FUNDS) (by simp [withdraw7]))
  have hdk := g (c := hasOne 1 24 0) (e := E_DEXMM) (by simp [withdraw7])
  have p88 : capOf (post (ix.key 1)) = capOf (db (ix.key 1)) - rd ix.data 1 8 := by
    simp only [capOf, u64At, A1.2]; rw [← hd, rd_hit _ _ 1 88 8 _ _ _ K1 (by rw [w7_effs]; rfl) (by omega), ev_sub ha1 (ev_u64 _ _ _ _)]
    exact mod_small (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (rd8 _ _))
  have hb1 : rd ix.data 1 8 ≤ capOf (db (ix.key 1)) := ha1
  have m1 : rd (post (ix.key 1)).data 0 4 = rd (db (ix.key 1)).data 0 4 := by
    rw [A1.2, ← hd]; exact rd_miss _ _ 1 0 4 _ _ K1 (by rw [w7_effs]; simp [withdraw7Effs, lk, lk1])
  refine ⟨by rw [d96, d88, d104]; omega, ?_, fun B => ?_, ?_⟩
  rotate_left 2
  · refine capB_of (TI := [1]) hd.symm P w7_idxS (low_ok (by rw [w7_effs]; decide)).1 (low_ok (by rw [w7_effs]; decide)).2 (by simp)
      (fun i hi => ?_) (fun i hi hn => ?_) (fun i hi h0 h => ?_) (fun _ => ?_)
    · simp only [List.mem_singleton] at hi; subst hi
      exact ⟨⟨ho1, hl1, hm1⟩, keyAt_eq (by simpa only [hasOne, evalC, eval, beq_iff_eq] using hdk)⟩
    · simp only [List.mem_cons, List.not_mem_nil, or_false, List.mem_singleton] at hi hn
      rcases hi with rfl | rfl
      · intro h; have := h.2.2; rw [hm0] at this; simp [DEX, PFL] at this
      · exact absurd rfl hn
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl
      · exact h0 rfl
      · have := h.2.2; rw [m1, hm1] at this; simp [DEX, PFL] at this
    · simp only [List.map_cons, List.map_nil, List.sum_cons, List.sum_nil, p88, d96]; omega
  · intro k hk hne
    obtain ⟨i, hi, rfl⟩ := changed_in hd.symm P w7_idxS hk.1 hne
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
    rcases hi with rfl | rfl
    · have := hk.2.2; rw [hm0] at this; simp [DEX, PFL] at this
    · have how' : rd (db (ix.key 1)).data 56 32 = (ix.key 2).toNat := by simpa only [hasOne, evalC, eval, beq_iff_eq] using how
      rw [keyAt_eq how']; exact signs_of hs (by omega)
  · refine books_of hd.symm P w7_idxS B (fun _ => ?_) fun i hi h0 => ?_
    · have := B _ ⟨ho0, hl0, hm0⟩; rw [d96, d88, d104]; omega
    · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl
      · exact absurd rfl h0
      · rw [A1.2, ← hd, rd_miss _ _ 1 0 4 _ _ K1 (by rw [w7_effs]; simp [withdraw7Effs, lk, lk1]), hm1]; simp [DEX, PFL]

end Proofs
