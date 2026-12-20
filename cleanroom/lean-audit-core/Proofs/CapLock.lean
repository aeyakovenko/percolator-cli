import Proofs.RfSolv
import Proofs.Main
import Proofs.SolvTrace
/-! THE CAPITAL + LOCK LEDGER on every trace: each Dex's totalCapital covers its portfolios' capital + locked margin.
The `core` handlers write above the lock (capB_of); RefreshLeg and the bankrupt settle move capital and lock with
totalCapital: a loss burns capital c130 and lock c133 while totalCapital drops by c135 = (c130 + c133) mod 2^64, a
realized gain credits both, the rebalance moves lock <-> capital. -/
namespace Proofs
open Svm Impl Audit Impl.Rf V C

set_option maxRecDepth 20000

attribute [local irreducible] Svm.rd Svm.mulDiv

/-- the portfolio shape afterwards was there before, under the wider write pattern -/
theorem shape_pf2 {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db) (P : Post p d1 post)
    (hl : es.all lowE2 = true) : ∀ f, isPflA p (post f) → isPflA p (db f) ∧ keyAt (post f) 24 = keyAt (db f) 24 := by
  intro f hF
  have hm : rd (post f).data 0 4 ≠ 0 := by rw [hF.2.2]; simp [PFL]
  by_cases o : (db f).owner = p
  · have o1 : (d1 f).owner = p := by rw [hd, applyE_owner]; exact o
    have := P.keep f o1
    refine ⟨⟨o, by rw [← hF.2.1, this.2, hd, applyE_size], ?_⟩, ?_⟩
    · rw [← hF.2.2, this.2, hd]; exact (low2 ix db es db hl f 0 4 (.inl (by omega))).symm
    · simp only [keyAt, this.2, hd]; rw [low2 ix db es db hl f 24 32 (.inr (by omega))]
  · exact absurd (rd_zero (P.newly f hF.1 (by rw [hd, applyE_owner]; exact o)) 4 0) hm

/-- a handler on (Dex 0, market 1, portfolio 2) writing low-or-high fields: the lock ledger from its one-portfolio step -/
theorem capL_012 {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db) (P : Post p d1 post)
    (hS : ∀ e ∈ es, e.idx ∈ [0, 1, 2]) (hl : es.all lowE2 = true) (L : CapLockLedger p db)
    (m0 : rd (db (ix.key 0)).data 0 4 = DEX) (m1 : rd (db (ix.key 1)).data 0 4 = MARKET) (pf : isPflA p (db (ix.key 2)))
    (hk : keyAt (db (ix.key 2)) 24 = ix.key 0)
    (h0 : u64At (db (ix.key 0)) 96 + capLk (post (ix.key 2)) ≤ u64At (post (ix.key 0)) 96 + capLk (db (ix.key 2))) :
    CapLockLedger p post :=
  have hDk := shape_kept2 hd P hl
  capg_of (g := capLk) (TI := [2]) (fun a b h => by simp only [capLk, capOf, u64At, h]) hd P hS hDk (shape_pf2 hd P hl) L (by simp)
    (fun i hi => by simp only [List.mem_singleton] at hi; subst hi; exact ⟨pf, hk⟩)
    (fun i hi hn h => by
      simp only [List.mem_cons, List.not_mem_nil, or_false] at hi hn
      rcases hi with rfl | rfl | rfl
      · have := h.2.2; rw [m0] at this; simp [DEX, PFL] at this
      · have := h.2.2; rw [m1] at this; simp [MARKET, PFL] at this
      · exact hn rfl)
    (fun i hi hne h => by
      have h' := hDk _ h
      simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
      rcases hi with rfl | rfl | rfl
      · exact hne rfl
      · exact not_dex m1 (by decide) h'
      · exact not_dex pf.2.2 (by decide) h')
    (fun _ => by simpa using h0)

theorem mod_le' (x : Nat) : x % 256 ^ 8 ≤ x := Nat.mod_le _ _

/-- RefreshLeg's settle path: capital + lock rise by at most what totalCapital rises -/
theorem rf_capl {ix : Ix} {db : Db} (ok : Ok ix db refresh.checks) (hp : evalC ix db probe = false) :
    eval ix db (u64 0 D_totalCapital) + eval ix db cap3 + eval ix db flock2 ≤
      eval ix db dtc2 + eval ix db (u64 2 F_cap) + eval ix db (u64 2 F_lockedMm) := by
  have g := fun c e (m : (c, e) ∈ refresh.checks) => ok _ m
  have w := fun {gd c : C} (m : (st (wh gd c), E_OVERFLOW) ∈ refresh.checks) => wh_get (st_get (g _ _ m) hp)
  have l1 := fun L => of_decide_eq_true (w (gd := lp (pos c135)) (c := .le c135 (u64 0 D_totalCapital)) (by simp [refresh]) L)
  have l5 := fun L => of_decide_eq_true (w (gd := poolPays) (c := noCarry dtc1 pp1) (by simp [refresh]) L)
  have l8 := fun L => of_decide_eq_true (w (gd := fronts) (c := noCarry dtc1 pp1) (by simp [refresh]) L)
  obtain ⟨-, -, -, -, -, k⟩ := rf_checks ok
  obtain ⟨-, -, l3, l4, -⟩ := k hp
  have hC := ev_u64 ix db 0 D_totalCapital
  have hK := ev_u64 ix db 2 F_cap
  have hF := ev_u64 ix db 2 F_lockedMm
  have a130 : eval ix db c130 ≤ eval ix db (u64 2 F_cap) := ev_mn_le _ _
  have a135 : eval ix db c135 ≤ eval ix db c130 + eval ix db c133 := Nat.mod_le _ _
  -- the loss
  have eL : ∀ x, evalC ix db (lp (pos x)) = (evalC ix db lossC && decide (0 < eval ix db x)) := fun x => by
    simp only [lp, pos, Impl.lt, evalC, eval]; simp [Nat.pos_iff_ne_zero]
  have A : eval ix db (u64 0 D_totalCapital) + eval ix db cap1 + eval ix db flock1 ≤
      eval ix db dtc1 + eval ix db (u64 2 F_cap) + eval ix db (u64 2 F_lockedMm) ∧ eval ix db cap1 < W64 ∧
      eval ix db flock1 < W64 ∧ eval ix db dtc1 < W64 := by
    by_cases hl : evalC ix db lossC = true
    · have t : ∀ x, evalC ix db (lp (pos x)) = decide (0 < eval ix db x) := fun x => by rw [eL, hl, Bool.true_and]
      have sub0 : ∀ a b : V, eval ix db a < W64 → eval ix db (V.sub a b) = eval ix db a - 0 → eval ix db b = 0 →
          eval ix db (V.sub a b) = eval ix db a - eval ix db b := fun a b _ h hb => by rw [h, hb]
      have e1 : eval ix db cap1 = eval ix db (u64 2 F_cap) - eval ix db c130 := by
        simp only [cap1, ev_ite, t]; split
        · exact ev_sub a130 hK
        · next h => simp at h; omega
      have e2 : eval ix db flock1 = eval ix db (u64 2 F_lockedMm) - eval ix db c133 := by
        simp only [flock1, ev_ite]; split
        · next h => exact ev_sub (l3 h) hF
        · next h => rw [t] at h; simp at h; omega
      have e3 : eval ix db dtc1 = eval ix db (u64 0 D_totalCapital) - eval ix db c135 := by
        simp only [dtc1, ev_ite]; split
        · next h => exact ev_sub (l1 h) hC
        · next h => rw [t] at h; simp at h; omega
      have : eval ix db c133 ≤ eval ix db (u64 2 F_lockedMm) ∨ eval ix db c133 = 0 := by
        by_cases h0 : 0 < eval ix db c133
        · exact .inl (l3 (by rw [t]; simpa using h0))
        · omega
      have : eval ix db c135 ≤ eval ix db (u64 0 D_totalCapital) ∨ eval ix db c135 = 0 := by
        by_cases h0 : 0 < eval ix db c135
        · exact .inl (l1 (by rw [t]; simpa using h0))
        · omega
      rw [e1, e2, e3]; omega
    · have t : ∀ x, evalC ix db (lp (pos x)) = false := fun x => by rw [eL]; simp [hl]
      simp only [cap1, flock1, dtc1, ev_ite, t, Bool.false_eq_true, ↓reduceIte]; omega
  obtain ⟨eA, w1, wf1, wd1⟩ := A
  -- the realized gain
  have B : eval ix db cap2 ≤ eval ix db cap1 + (eval ix db dtc2 - eval ix db dtc1) ∧ eval ix db dtc1 ≤ eval ix db dtc2 ∧
      eval ix db cap2 < W64 := by
    simp only [cap2, dtc2, ev_ite]
    have eRz : evalC ix db realize = (evalC ix db poolPays || evalC ix db fronts) := rfl
    by_cases z : evalC ix db realize = true
    · have nc : eval ix db dtc1 + eval ix db pp1 < W64 := by
        rw [eRz] at z; cases hP : evalC ix db poolPays
        · simp [hP] at z; exact l8 z
        · exact l5 hP
      rw [if_pos z, if_pos z, ev_add nc]
      have := Nat.mod_le (eval ix db cap1 + eval ix db pp1) W64
      exact ⟨show (eval ix db cap1 + eval ix db pp1) % W64 ≤ _ by omega, by omega, add_lt _ _⟩
    · rw [if_neg z, if_neg z]; omega
  obtain ⟨eB, eB', w2⟩ := B
  -- the rebalance
  have Cc : eval ix db cap3 + eval ix db flock2 ≤ eval ix db cap2 + eval ix db flock1 := by
    simp only [cap3, flock2, ev_ite]
    have a113 : eval ix db c113u ≤ eval ix db cap2 := ev_mn_le _ _
    by_cases hd : evalC ix db down = true
    · rw [if_pos hd, if_pos hd, ev_sub (l4 hd) wf1]
      have := Nat.mod_le (eval ix db cap2 + eval ix db c115d) W64
      have := l4 hd
      show (eval ix db cap2 + eval ix db c115d) % W64 + _ ≤ _; omega
    · rw [if_neg hd, if_neg hd]
      by_cases hu : evalC ix db upC = true
      · rw [if_pos hu, if_pos hu, ev_sub a113 w2]
        have := Nat.mod_le (eval ix db flock1 + eval ix db c113u) W64
        show _ + (eval ix db flock1 + eval ix db c113u) % W64 ≤ _; omega
      · rw [if_neg hu, if_neg hu]; omega
  omega

/-- the post values of a (Dex 0, market 1, portfolio 2) handler's accounts 0 and 2 -/
theorem post_hit {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db) (P : Post p d1 post)
    {i : Nat} (K : KeysOk ix i es) (ho : (db (ix.key i)).owner = p) (o : Nat) (v : V) (ho8 : o + 8 ≤ (db (ix.key i)).data.size)
    (hv : lk i o 8 es = .hit v) : u64At (post (ix.key i)) o = eval ix db v % 256 ^ 8 := by
  have A := acct_post hd P ho
  simp only [u64At, A.2]; rw [hd]; exact rd_hit _ _ i o 8 v _ _ K hv ho8

theorem rf_capL {W : World} {ix : Ix} {db post : Db} (r : run W refresh ix db = .ok post) (L : CapLockLedger ix.prog db) :
    CapLockLedger ix.prog post := by
  obtain ⟨ok, P, hc⟩ := post_of_run r
  have pe := hc rfl
  generalize hd : applyE ix db refresh.effs db = d1 at P pe
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ refresh.checks) => ok (c, e) m
  obtain ⟨-, nd, hl0, -, hl2, -⟩ := rf_checks ok
  have hk : ∀ i ∈ [0, 1, 2], ∀ j ∈ [0, 1, 2], i ≠ j → ix.key i ≠ ix.key j := by
    intro i hi j hj hij; simp only [List.mem_cons, List.not_mem_nil, or_false] at hi hj
    exact nodup_ne nd (by omega) (by omega) hij
  have ho0 := g (c := owned 0) (e := E_OWNER) (by simp [refresh])
  have ho2 := g (c := owned 2) (e := E_OWNER) (by simp [refresh])
  have hm0 := g (c := magic 0 DEX) (e := E_MAGIC) (by simp [refresh])
  have hm1 := g (c := magic 1 MARKET) (e := E_MAGIC) (by simp [refresh])
  have hm2 := g (c := magic 2 PFL) (e := E_MAGIC) (by simp [refresh])
  have hdk := g (c := hasOne 2 24 0) (e := E_DEXMM) (by simp [refresh])
  simp only [owned, magic, evalC, eval, beq_iff_eq, BitVec.toNat_inj] at ho0 ho2 hm0 hm1 hm2
  have K0 := keysOkS ix _ _ rf_idx hk 0 (by simp)
  have K2 := keysOkS ix _ _ rf_idx hk 2 (by simp)
  have p96 := post_hit hd.symm P K0 ho0 96 (.ite probe (u64 0 D_totalCapital) dtc2) (by omega) (by rfl)
  have p88 := post_hit hd.symm P K2 ho2 88 (.ite probe (u64 2 F_cap) cap3) (by omega) (by rfl)
  have p16 := post_hit hd.symm P K2 ho2 16 (.ite probe (u64 2 F_lockedMm) flock2) (by omega) (by rfl)
  refine capL_012 hd.symm P rf_idx rf_lowE2 L hm0 hm1 ⟨ho2, hl2, hm2⟩
    (keyAt_eq (by simpa only [hasOne, evalC, eval, beq_iff_eq] using hdk)) ?_
  have e96 : eval ix db (u64 0 D_totalCapital) = u64At (db (ix.key 0)) 96 := rfl
  have e88 : eval ix db (u64 2 F_cap) = u64At (db (ix.key 2)) 88 := rfl
  have e16 : eval ix db (u64 2 F_lockedMm) = u64At (db (ix.key 2)) 16 := rfl
  simp only [capLk, capOf, p96, p88, p16, ev_ite]
  by_cases hp : evalC ix db probe = true
  · simp only [hp, ↓reduceIte]
    rw [mod8 (ev_u64 _ _ _ _), mod8 (ev_u64 _ _ _ _), mod8 (ev_u64 _ _ _ _), e96, e88, e16]; omega
  · have hp' : evalC ix db probe = false := by simpa using hp
    have := rf_capl ok hp'
    have w := (rf_conserve ok hp').2.1
    simp only [hp, Bool.false_eq_true, ↓reduceIte]
    rw [mod8 w]
    have := mod_le' (eval ix db cap3); have := mod_le' (eval ix db flock2)
    omega

theorem bk_capL {W : World} {ix : Ix} {db post : Db} (r : run W settleB ix db = .ok post) (L : CapLockLedger ix.prog db) :
    CapLockLedger ix.prog post := by
  obtain ⟨ok, P, hc⟩ := post_of_run r
  have pe := hc rfl
  generalize hd : applyE ix db settleB.effs db = d1 at P pe
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ settleB.checks) => ok (c, e) m
  have nd := g (c := .nodup 3) (e := E_ALIAS) (by simp [settleB])
  have hk : ∀ i ∈ [0, 1, 2], ∀ j ∈ [0, 1, 2], i ≠ j → ix.key i ≠ ix.key j := by
    intro i hi j hj hij; simp only [List.mem_cons, List.not_mem_nil, or_false] at hi hj
    exact nodup_ne nd (by omega) (by omega) hij
  have ho0 := g (c := owned 0) (e := E_OWNER) (by simp [settleB])
  have ho2 := g (c := owned 2) (e := E_OWNER) (by simp [settleB])
  have hl0 := g (c := .eq (V.dlen 0) (V.lit 136)) (e := E_ACCDATA) (by simp [settleB])
  have hl2 := g (c := .eq (V.dlen 2) (V.lit 976)) (e := E_ACCDATA) (by simp [settleB])
  have hm0 := g (c := magic 0 DEX) (e := E_MAGIC) (by simp [settleB])
  have hm1 := g (c := magic 1 MARKET) (e := E_MAGIC) (by simp [settleB])
  have hm2 := g (c := magic 2 PFL) (e := E_MAGIC) (by simp [settleB])
  have hdk := g (c := hasOne 2 24 0) (e := E_DEXMM) (by simp [settleB])
  have cC : eval ix db c135 ≤ eval ix db (u64 0 D_totalCapital) :=
    of_decide_eq_true (g (c := .le c135 (u64 0 D_totalCapital)) (e := E_OVERFLOW) (by simp [settleB]))
  have cF : eval ix db c133 ≤ eval ix db (u64 2 F_lockedMm) :=
    of_decide_eq_true (g (c := .le c133 (u64 2 F_lockedMm)) (e := E_OVERFLOW) (by simp [settleB]))
  simp only [owned, magic, evalC, eval, beq_iff_eq, BitVec.toNat_inj] at ho0 ho2 hl0 hl2 hm0 hm1 hm2
  have K0 := keysOkS ix _ _ bk_idx hk 0 (by simp)
  have K2 := keysOkS ix _ _ bk_idx hk 2 (by simp)
  have p96 := post_hit hd.symm P K0 ho0 96 (V.sub (u64 0 D_totalCapital) c135) (by omega) (by rfl)
  have p88 := post_hit hd.symm P K2 ho2 88 (V.sub (u64 2 F_cap) c130) (by omega) (by rfl)
  have p16 := post_hit hd.symm P K2 ho2 16 (V.sub (u64 2 F_lockedMm) c133) (by omega) (by rfl)
  refine capL_012 hd.symm P bk_idx (by decide +kernel) L hm0 hm1 ⟨ho2, hl2, hm2⟩
    (keyAt_eq (by simpa only [hasOne, evalC, eval, beq_iff_eq] using hdk)) ?_
  have a130 : eval ix db c130 ≤ eval ix db (u64 2 F_cap) := ev_mn_le _ _
  have a135 : eval ix db c135 ≤ eval ix db c130 + eval ix db c133 := Nat.mod_le _ _
  have e96 : eval ix db (u64 0 D_totalCapital) = u64At (db (ix.key 0)) 96 := rfl
  have e88 : eval ix db (u64 2 F_cap) = u64At (db (ix.key 2)) 88 := rfl
  have e16 : eval ix db (u64 2 F_lockedMm) = u64At (db (ix.key 2)) 16 := rfl
  simp only [capLk, capOf, p96, p88, p16]
  rw [ev_sub cC (ev_u64 _ _ _ _), ev_sub a130 (ev_u64 _ _ _ _), ev_sub cF (ev_u64 _ _ _ _),
    mod8 (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (ev_u64 _ _ _ _)), mod8 (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (ev_u64 _ _ _ _)),
    mod8 (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (ev_u64 _ _ _ _))]
  omega

theorem capL_core {W : World} {ix : Ix} {db post : Db} (r : core W ix db = .ok post) (L : CapLockLedger ix.prog db) :
    CapLockLedger ix.prog post := by
  rcases core_run r with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
  · exact (dep_prom h).2.2.2.2 L
  · exact (orc_prom h).2.2.2.2 L
  · exact (w7_prom h).2.2.2.2 L
  · exact (lq_prom h).2.2.2.2.2 L
  · exact (tr_prom h).2.2.2.2.2.2 L

/-- "USERS ARE COVERED": the capital + lock ledger on every trace of the slice with RefreshLeg and the bankrupt settle -/
theorem capL_trace (W : World) (p : Key) : CapLockTrace W p := by
  intro db post L R
  induction R with
  | refl => exact L
  | own ix _ hp hr ih =>
    subst hp
    rcases coreAll2_run hr with h | h
    · exact bk_capL h ih
    · rcases coreAll_run h with ⟨-, h⟩ | ⟨-, h⟩
      · exact rf_capL h ih
      · exact capL_core h ih
  | other q ix _ hq hr ih => exact capg_other (g := capLk) (fun a b h => by simp only [capLk, capOf, u64At, h]) hq ((W q).2 _ _ _ hr) ih

end Proofs
