import Proofs.Solv
import Impl.Bankrupt
/-! The bankrupt settle keeps system solvency: what capital, buffer and fronting pay moves between the Dex's buckets;
the shortfall beyond the buffer is written off (a liability nobody holds: winners are paid only from the pool). -/
namespace Proofs
open Svm Impl Audit Rf Bk

theorem ev_mn_le_l {ix : Ix} {db : Db} (a b : V) : eval ix db (mn a b) ≤ eval ix db a := by
  simp only [mn, eval, Impl.lt, evalC]
  by_cases h : eval ix db b ≤ eval ix db a <;> simp [h] <;> omega

/-- system solvency, general: the handler's Dex (index 0) keeps its buckets within its vault, other Dexes untouched -/
theorem solv_gen {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} {S : List Nat} (hd : d1 = applyE ix db es db)
    (P : Post p d1 post) (hS : ∀ e ∈ es, e.idx ∈ S) (h80 : ∀ e ∈ es, ∀ i o w v, e = .put i o w v → 80 ≤ o)
    (hl : ∀ e ∈ es, ∀ i v, e ≠ .lam i v) (B : SystemSolvent p db)
    (h0 : isDexA p (db (ix.key 0)) → u64At (post (ix.key 0)) 88 = u64At (db (ix.key 0)) 88 ∧
      u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 + u64At (post (ix.key 0)) 112 + u64At (post (ix.key 0)) 128
        = u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104 + u64At (db (ix.key 0)) 112 + u64At (db (ix.key 0)) 128)
    (hmag : ∀ i ∈ S, ix.key i ≠ ix.key 0 → ¬ isDexA p (db (ix.key i))) : SystemSolvent p post := by
  intro d hD
  have hD0 := (shape_kept hd P h80 hl).1 d hD
  by_cases e : d = ix.key 0
  · subst e; have := B _ hD0; have := h0 hD0; omega
  · by_cases h : ∃ i ∈ S, ix.key i = d
    · obtain ⟨i, hi, rfl⟩ := h; exact absurd hD0 (hmag i hi e)
    · have u := (untouched hd P hS hD0.1 fun i hi e => h ⟨i, hi, e⟩).2
      have := B d hD0; simp only [u64At, u] at this ⊢; exact this

/-- writes that avoid the magic (0..4) and a portfolio's Dex field (24..56) -/
def lowE2 : E → Bool
  | .put _ o w _ => decide (56 ≤ o) || (decide (4 ≤ o) && decide (o + w ≤ 24))
  | .lam _ _ => false

theorem low2 (ix : Ix) (db0 : Db) : ∀ es db, (es.all lowE2 = true) →
    ∀ k o w, (o + w ≤ 4 ∨ (24 ≤ o ∧ o + w ≤ 56)) → rd (applyE ix db0 es db k).data o w = rd (db k).data o w
  | [], _, _, _, _, _, _ => rfl
  | e :: es, db, h, k, o, w, hw => by
    simp only [List.all_cons, Bool.and_eq_true] at h
    simp only [applyE]
    rw [low2 ix db0 es _ h.2 k o w hw]
    cases e with
    | put i o' w' v =>
      have h1 := h.1; simp only [lowE2, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq] at h1
      simp only [ap1, upd]; split
      · next he => subst he; exact rd_wr_disj _ _ _ _ _ _ (by omega)
      · rfl
    | lam i v => simp [lowE2] at h

theorem shape_kept2 {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db) (P : Post p d1 post)
    (hl : es.all lowE2 = true) : ∀ d, isDexA p (post d) → isDexA p (db d) := by
  intro d hD
  have hm : rd (post d).data 0 4 ≠ 0 := by rw [hD.2.2]; simp [DEX]
  by_cases o : (db d).owner = p
  · have o1 : (d1 d).owner = p := by rw [hd, applyE_owner]; exact o
    have := P.keep d o1
    refine ⟨o, by rw [← hD.2.1, this.2, hd, applyE_size], ?_⟩
    rw [← hD.2.2, this.2, hd]; exact (low2 ix db es db hl d 0 4 (.inl (by omega))).symm
  · exact absurd (rd_zero (P.newly d hD.1 (by rw [hd, applyE_owner]; exact o)) 4 0) hm

/-- system solvency with the wider write pattern -/
theorem solv_gen2 {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} {S : List Nat} (hd : d1 = applyE ix db es db)
    (P : Post p d1 post) (hS : ∀ e ∈ es, e.idx ∈ S) (hl : es.all lowE2 = true) (B : SystemSolvent p db)
    (h0 : isDexA p (db (ix.key 0)) → u64At (post (ix.key 0)) 88 = u64At (db (ix.key 0)) 88 ∧
      u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 + u64At (post (ix.key 0)) 112 + u64At (post (ix.key 0)) 128
        = u64At (db (ix.key 0)) 96 + u64At (db (ix.key 0)) 104 + u64At (db (ix.key 0)) 112 + u64At (db (ix.key 0)) 128)
    (hmag : ∀ i ∈ S, ix.key i ≠ ix.key 0 → ¬ isDexA p (db (ix.key i))) : SystemSolvent p post := by
  intro d hD
  have hD0 := shape_kept2 hd P hl d hD
  by_cases e : d = ix.key 0
  · subst e; have := B _ hD0; have := h0 hD0; omega
  · by_cases h : ∃ i ∈ S, ix.key i = d
    · obtain ⟨i, hi, rfl⟩ := h; exact absurd hD0 (hmag i hi e)
    · have u := (untouched hd P hS hD0.1 fun i hi e => h ⟨i, hi, e⟩).2
      have := B d hD0; simp only [u64At, u] at this ⊢; exact this

theorem bk_idx : ∀ e ∈ settleB.effs, e.idx ∈ [0, 1, 2] := by decide +kernel

theorem bk_solv {W : World} {ix : Ix} {db post : Db} (r : run W settleB ix db = .ok post) (B : SystemSolvent ix.prog db) :
    SystemSolvent ix.prog post := by
  obtain ⟨ok, P, hc⟩ := post_of_run r
  have pe := hc rfl
  generalize hd : applyE ix db settleB.effs db = d1 at P pe
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ settleB.checks) => ok (c, e) m
  have nd := g (c := .nodup 3) (e := E_ALIAS) (by simp [settleB])
  have hk : ∀ i ∈ [0, 1, 2], ∀ j ∈ [0, 1, 2], i ≠ j → ix.key i ≠ ix.key j := by
    intro i hi j hj hij; simp only [List.mem_cons, List.not_mem_nil, or_false] at hi hj
    exact nodup_ne nd (by omega) (by omega) hij
  have ho0 := g (c := owned 0) (e := E_OWNER) (by simp [settleB])
  have hl0 := g (c := .eq (V.dlen 0) (V.lit 136)) (e := E_ACCDATA) (by simp [settleB])
  have hm1 := g (c := magic 1 MARKET) (e := E_MAGIC) (by simp [settleB])
  have hm2 := g (c := magic 2 PFL) (e := E_MAGIC) (by simp [settleB])
  have nc : eval ix db c135 + eval ix db bc < W64 := of_decide_eq_true (g (c := C.noCarry c135 bc) (e := E_OVERFLOW) (by simp [settleB]))
  have bB : eval ix db bc ≤ eval ix db (u64 0 D_totalBuffer) := of_decide_eq_true (g (c := .le bc (u64 0 D_totalBuffer)) (e := E_OVERFLOW) (by simp [settleB]))
  have cC : eval ix db c135 ≤ eval ix db (u64 0 D_totalCapital) := of_decide_eq_true (g (c := .le c135 (u64 0 D_totalCapital)) (e := E_OVERFLOW) (by simp [settleB]))
  have iI : eval ix db (u64 0 D_totalInsurance) + eval ix db rep < W64 :=
    of_decide_eq_true (g (c := C.noCarry (u64 0 D_totalInsurance) rep) (e := E_OVERFLOW) (by simp [settleB]))
  have rR : eval ix db (u64 0 D_totalResidual) + eval ix db toR < W64 :=
    of_decide_eq_true (g (c := C.noCarry (u64 0 D_totalResidual) toR) (e := E_OVERFLOW) (by simp [settleB]))
  simp only [owned, magic, evalC, eval, beq_iff_eq, BitVec.toNat_inj] at ho0 hl0 hm1 hm2
  have K0 := keysOkS ix _ _ bk_idx hk 0 (by simp)
  have A0 := acct_post hd.symm P ho0
  have s0 : 136 = (db (ix.key 0)).data.size := hl0.symm
  -- the amounts
  have hcr : eval ix db cr = eval ix db c135 + eval ix db bc := ev_add nc
  have hrep : eval ix db rep ≤ eval ix db cr := ev_mn_le_l _ _
  have hto : eval ix db toR = eval ix db cr - eval ix db rep := ev_sub hrep (by rw [hcr]; exact nc)
  have hit : ∀ (o : Nat) (v : V), o + 8 ≤ 136 → lk 0 o 8 settleB.effs = .hit v →
      u64At (post (ix.key 0)) o = eval ix db v % 256 ^ 8 := fun o v ho hv => by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_hit _ _ 0 o 8 v _ _ K0 hv (by omega)
  have p96 := hit 96 (V.sub (u64 0 D_totalCapital) c135) (by decide) (by rfl)
  have p104 := hit 104 (V.add (u64 0 D_totalInsurance) rep) (by decide) (by rfl)
  have p112 := hit 112 (V.add (u64 0 D_totalResidual) toR) (by decide) (by rfl)
  have p128 := hit 128 (V.sub (u64 0 D_totalBuffer) bc) (by decide) (by rfl)
  have m88 : lk 0 88 8 settleB.effs = .miss := by
    have h : isMiss (lk 0 88 8 settleB.effs) = true := by decide +kernel
    revert h; cases lk 0 88 8 settleB.effs <;> simp [isMiss]
  have p88 : u64At (post (ix.key 0)) 88 = u64At (db (ix.key 0)) 88 := by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_miss _ _ 0 88 8 _ _ K0 m88
  rw [ev_sub cC (ev_u64 _ _ _ _), mod_small (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (ev_u64 _ _ _ _))] at p96
  rw [ev_add iI, mod_small iI] at p104
  rw [ev_add rR, mod_small rR] at p112
  rw [ev_sub bB (ev_u64 _ _ _ _), mod_small (Nat.lt_of_le_of_lt (Nat.sub_le _ _) (ev_u64 _ _ _ _))] at p128
  refine solv_gen2 hd.symm P bk_idx (by decide +kernel) B
    (fun _ => ⟨p88, ?_⟩) fun i hi h0 => ?_
  · rw [p96, p104, p112, p128]
    have : eval ix db (u64 0 D_totalCapital) = u64At (db (ix.key 0)) 96 := rfl
    have : eval ix db (u64 0 D_totalInsurance) = u64At (db (ix.key 0)) 104 := rfl
    have : eval ix db (u64 0 D_totalResidual) = u64At (db (ix.key 0)) 112 := rfl
    have : eval ix db (u64 0 D_totalBuffer) = u64At (db (ix.key 0)) 128 := rfl
    omega
  · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
    rcases hi with rfl | rfl | rfl
    · exact absurd rfl h0
    · exact not_dex hm1 (by decide)
    · exact not_dex hm2 (by decide)

end Proofs
