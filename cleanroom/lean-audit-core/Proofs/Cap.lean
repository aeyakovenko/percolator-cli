import Proofs.Run
/-! THE CAPITAL LEDGER, generic: sums over portfolio lists, a step that changes the capital of the portfolios `T` of the
Dex `k0` and its totalCapital in step, and the low-offset frame (every effect writes at offset >= 80, so magics, sizes,
owners and a portfolio's Dex field stay). -/
namespace Proofs
open Svm Impl Audit

theorem sum_split (g : Key → Nat) (P : Key → Bool) : ∀ fs : List Key,
    (fs.map g).sum = ((fs.filter P).map g).sum + ((fs.filter fun x => !P x).map g).sum
  | [] => rfl
  | x :: xs => by
    have := sum_split g P xs
    cases h : P x <;> simp [List.filter_cons, h] <;> omega

theorem sub_sum_le (g : Key → Nat) {l₁ l₂ : List Key} (h : l₁.Sublist l₂) : (l₁.map g).sum ≤ (l₂.map g).sum := by
  induction h with
  | slnil => exact Nat.le_refl _
  | cons a _ ih => simp only [List.map_cons, List.sum_cons]; omega
  | cons_cons a _ ih => simp only [List.map_cons, List.sum_cons]; omega

theorem inter_le (g : Key → Nat) {fs T : List Key} (nfs : fs.Nodup) (nT : T.Nodup) :
    ((fs.filter fun x => decide (x ∈ T)).map g).sum ≤ (T.map g).sum := by
  have n1 : (fs.filter fun x => decide (x ∈ T)).Nodup := nfs.sublist List.filter_sublist
  have n2 : (T.filter fun x => decide (x ∈ fs)).Nodup := nT.sublist List.filter_sublist
  have pm := (List.perm_ext_iff_of_nodup n1 n2).2 fun a => by simp [List.mem_filter, and_comm]
  rw [List.Perm.sum_nat (pm.map g)]; exact sub_sum_le g List.filter_sublist

theorem sum_map_add {α : Type} (f g : α → Nat) : ∀ l : List α, (l.map fun x => f x + g x).sum = (l.map f).sum + (l.map g).sum
  | [] => rfl
  | x :: xs => by simp only [List.map_cons, List.sum_cons, sum_map_add f g xs]; omega

/-- the ledger over a per-portfolio weight `g` (capital; capital + lock) -/
def CapG (g : Acct → Nat) (p : Key) (db : Db) : Prop := ∀ d, isDexA p (db d) → ∀ fs : List Key, fs.Nodup →
  (∀ f ∈ fs, isPflA p (db f) ∧ keyAt (db f) 24 = d) → (fs.map fun f => g (db f)).sum ≤ u64At (db d) 96
def capLk (a : Acct) : Nat := capOf a + u64At a 16

theorem capg_step {g : Acct → Nat} {p : Key} {db post : Db} (k0 : Key) (T : List Key) (nT : T.Nodup) (L : CapG g p db)
    (hD : ∀ d, isDexA p (post d) → isDexA p (db d))
    (hF : ∀ f, isPflA p (post f) → isPflA p (db f) ∧ keyAt (post f) 24 = keyAt (db f) 24)
    (hT : ∀ t ∈ T, isPflA p (db t) ∧ keyAt (db t) 24 = k0)
    (hfr : ∀ f, f ∉ T → isPflA p (db f) → g (post f) = g (db f))
    (h0 : isDexA p (post k0) → u64At (db k0) 96 + (T.map fun t => g (post t)).sum ≤ u64At (post k0) 96 + (T.map fun t => g (db t)).sum)
    (ho : ∀ d, d ≠ k0 → isDexA p (post d) → u64At (post d) 96 = u64At (db d) 96) : CapG g p post := by
  intro d hd fs nfs hfs
  have pre : ∀ f ∈ fs, isPflA p (db f) ∧ keyAt (db f) 24 = d := fun f hf =>
    have := hF f (hfs f hf).1; ⟨this.1, this.2.symm.trans (hfs f hf).2⟩
  have spl := sum_split (fun f => g (post f)) (fun x => decide (x ∈ T)) fs
  have out : ((fs.filter fun x => !decide (x ∈ T)).map fun f => g (post f)).sum
      = ((fs.filter fun x => !decide (x ∈ T)).map fun f => g (db f)).sum := by
    refine congrArg List.sum (List.map_congr_left fun f hf => ?_)
    simp only [List.mem_filter, Bool.not_eq_true', decide_eq_false_iff_not] at hf
    exact hfr f hf.2 (pre f hf.1).1
  by_cases e : d = k0
  · subst e
    have nd' : ((fs.filter fun x => !decide (x ∈ T)) ++ T).Nodup := by
      refine List.nodup_append.2 ⟨nfs.sublist List.filter_sublist, nT, ?_⟩
      intro a ha b hb hab; subst hab; simp only [List.mem_filter, Bool.not_eq_true', decide_eq_false_iff_not] at ha; exact ha.2 hb
    have Lp := L d (hD d hd) _ nd' fun f hf => by
      rcases List.mem_append.1 hf with h | h
      · exact pre f (List.mem_filter.1 h).1
      · exact hT f h
    simp only [List.map_append, List.sum_append] at Lp
    have il := inter_le (fun f => g (post f)) nfs nT
    have := h0 hd
    rw [spl, out]; omega
  · have none : (fs.filter fun x => decide (x ∈ T)) = [] := by
      apply List.filter_eq_nil_iff.2; intro f hf ht
      exact e ((pre f hf).2.symm.trans (hT f (by simpa using ht)).2)
    have Lp := L d (hD d hd) fs nfs pre
    have spl' := sum_split (fun f => g (db f)) (fun x => decide (x ∈ T)) fs
    rw [none] at spl spl'; rw [ho d e hd, spl, out]; simp only [List.map_nil, List.sum_nil, Nat.zero_add] at spl' ⊢; omega

/-- effects writing only at offsets >= 80 keep every account's low bytes, owner and size -/
theorem low80 (ix : Ix) (db0 : Db) : ∀ es db, (∀ e ∈ es, ∀ i o w v, e = .put i o w v → 80 ≤ o) → (∀ e ∈ es, ∀ i v, e ≠ .lam i v) →
    ∀ k o w, o + w ≤ 80 → rd (applyE ix db0 es db k).data o w = rd (db k).data o w
  | [], _, _, _, _, _, _, _ => rfl
  | e :: es, db, h, hl, k, o, w, hw => by
    simp only [applyE]
    rw [low80 ix db0 es _ (fun e he => h e (List.mem_cons_of_mem _ he)) (fun e he => hl e (List.mem_cons_of_mem _ he)) k o w hw]
    cases e with
    | put i o' w' v =>
      have := h _ List.mem_cons_self i o' w' v rfl
      simp only [ap1, upd]; split
      · next he => subst he; exact rd_wr_disj _ _ _ _ _ _ (.inr (by omega))
      · rfl
    | lam i v => exact absurd rfl (hl _ List.mem_cons_self i v)

/-- the Dex / portfolio shape afterwards was there before (low-offset frame, Core's accounts kept, new ones zeroed) -/
theorem shape_kept {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db) (P : Post p d1 post)
    (h80 : ∀ e ∈ es, ∀ i o w v, e = .put i o w v → 80 ≤ o) (hl : ∀ e ∈ es, ∀ i v, e ≠ .lam i v) :
    (∀ d, isDexA p (post d) → isDexA p (db d)) ∧
    (∀ f, isPflA p (post f) → isPflA p (db f) ∧ keyAt (post f) 24 = keyAt (db f) 24) := by
  have kept : ∀ k, (post k).owner = p → rd (post k).data 0 4 ≠ 0 → (db k).owner = p ∧ (post k).data.size = (db k).data.size ∧
      ∀ o w, o + w ≤ 80 → rd (post k).data o w = rd (db k).data o w := by
    intro k ho hm
    by_cases o : (db k).owner = p
    · have o1 : (d1 k).owner = p := by rw [hd, applyE_owner]; exact o
      have := P.keep k o1
      refine ⟨o, by rw [this.2, hd, applyE_size], fun o' w hw => ?_⟩
      rw [this.2, hd]; exact low80 ix db es db h80 hl k o' w hw
    · exact absurd (rd_zero (P.newly k ho (by rw [hd, applyE_owner]; exact o)) 4 0) hm
  refine ⟨fun d hD => ?_, fun f hF => ?_⟩
  · have K := kept d hD.1 (by rw [hD.2.2]; simp [DEX])
    exact ⟨K.1, K.2.1 ▸ hD.2.1, (K.2.2 0 4 (by omega)) ▸ hD.2.2⟩
  · have K := kept f hF.1 (by rw [hF.2.2]; simp [PFL])
    exact ⟨⟨K.1, K.2.1 ▸ hF.2.1, (K.2.2 0 4 (by omega)) ▸ hF.2.2⟩, by simp only [keyAt, K.2.2 24 32 (by omega)]⟩

def lowE : E → Bool
  | .put _ o _ _ => decide (80 ≤ o)
  | .lam _ _ => false
theorem low_ok {es : List E} (h : es.all lowE = true) :
    (∀ e ∈ es, ∀ i o w v, e = .put i o w v → 80 ≤ o) ∧ (∀ e ∈ es, ∀ i v, e ≠ .lam i v) := by
  simp only [List.all_eq_true] at h
  exact ⟨fun e he i o w v hev => by have := h e he; subst hev; simpa [lowE] using this,
    fun e he i v hev => by have := h e he; subst hev; simp [lowE] at this⟩

/-- a declared handler writing indices `S`, whose portfolios `TI` (of its Dex, index 0) move by at most what the Dex's
totalCapital moves, keeps the `g`-ledger (`g` reads the data only; the shape frame given) -/
theorem capg_of {g : Acct → Nat} (hg : ∀ a b : Acct, a.data = b.data → g a = g b) {p : Key} {ix : Ix} {db d1 post : Db}
    {es : List E} {S TI : List Nat} (hd : d1 = applyE ix db es db) (P : Post p d1 post) (hS : ∀ e ∈ es, e.idx ∈ S)
    (hDk : ∀ d, isDexA p (post d) → isDexA p (db d))
    (hFk : ∀ f, isPflA p (post f) → isPflA p (db f) ∧ keyAt (post f) 24 = keyAt (db f) 24)
    (L : CapG g p db) (nT : (TI.map ix.key).Nodup)
    (hT : ∀ i ∈ TI, isPflA p (db (ix.key i)) ∧ keyAt (db (ix.key i)) 24 = ix.key 0)
    (hnp : ∀ i ∈ S, i ∉ TI → ¬ isPflA p (db (ix.key i)))
    (hmag : ∀ i ∈ S, ix.key i ≠ ix.key 0 → ¬ isDexA p (post (ix.key i)))
    (h0 : isDexA p (post (ix.key 0)) → u64At (db (ix.key 0)) 96 + (TI.map fun i => g (post (ix.key i))).sum
      ≤ u64At (post (ix.key 0)) 96 + (TI.map fun i => g (db (ix.key i))).sum) : CapG g p post := by
  refine capg_step (ix.key 0) (TI.map ix.key) nT L hDk hFk (fun t ht => ?_) (fun f hf hp => ?_) (fun hd0 => ?_) (fun d e hD => ?_)
  · obtain ⟨i, hi, rfl⟩ := List.mem_map.1 ht; exact hT i hi
  · by_cases h : ∃ i ∈ S, ix.key i = f
    · obtain ⟨i, hi, rfl⟩ := h
      exact absurd hp (hnp i hi fun hti => hf (List.mem_map.2 ⟨i, hti, rfl⟩))
    · exact hg _ _ (untouched hd P hS hp.1 fun i hi e => h ⟨i, hi, e⟩).2
  · simpa only [List.map_map, Function.comp_def] using h0 hd0
  · by_cases h : ∃ i ∈ S, ix.key i = d
    · obtain ⟨i, hi, rfl⟩ := h; exact absurd hD (hmag i hi e)
    · have o := (hDk d hD).1
      simp only [u64At, (untouched hd P hS o fun i hi e => h ⟨i, hi, e⟩).2]

/-- both capital ledgers, one handler step -/
def CapBoth (p : Key) (db post : Db) : Prop := (CapLedger p db → CapLedger p post) ∧ (CapLockLedger p db → CapLockLedger p post)

/-- a declared handler writing indices `S` (offsets >= 80), the capital of its portfolios `TI` (of its Dex, index 0)
moving with the Dex's totalCapital: both capital ledgers survive (the lock @16 is below the writes) -/
theorem capB_of {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} {S TI : List Nat} (hd : d1 = applyE ix db es db)
    (P : Post p d1 post) (hS : ∀ e ∈ es, e.idx ∈ S) (h80 : ∀ e ∈ es, ∀ i o w v, e = .put i o w v → 80 ≤ o)
    (hl : ∀ e ∈ es, ∀ i v, e ≠ .lam i v) (nT : (TI.map ix.key).Nodup)
    (hT : ∀ i ∈ TI, isPflA p (db (ix.key i)) ∧ keyAt (db (ix.key i)) 24 = ix.key 0)
    (hnp : ∀ i ∈ S, i ∉ TI → ¬ isPflA p (db (ix.key i)))
    (hmag : ∀ i ∈ S, ix.key i ≠ ix.key 0 → ¬ isDexA p (post (ix.key i)))
    (h0 : isDexA p (post (ix.key 0)) → u64At (post (ix.key 0)) 96 + (TI.map fun i => capOf (db (ix.key i))).sum
      = u64At (db (ix.key 0)) 96 + (TI.map fun i => capOf (post (ix.key i))).sum) : CapBoth p db post := by
  have SH := shape_kept hd P h80 hl
  have lk : (TI.map fun i => u64At (post (ix.key i)) 16) = (TI.map fun i => u64At (db (ix.key i)) 16) :=
    List.map_congr_left fun i hi => by
      have A := acct_post hd P (hT i hi).1.1
      simp only [u64At, A.2]; rw [hd]; exact low80 ix db es db h80 hl _ 16 8 (by omega)
  refine ⟨fun L => capg_of (g := capOf) (fun a b h => by simp only [capOf, u64At, h]) hd P hS SH.1 SH.2 L nT hT hnp hmag
    fun h => by have := h0 h; omega,
    fun L => capg_of (g := capLk) (fun a b h => by simp only [capLk, capOf, u64At, h]) hd P hS SH.1 SH.2 L nT hT hnp hmag
    fun h => ?_⟩
  have := h0 h
  have e : ∀ q : Db, (TI.map fun i => capLk (q (ix.key i))).sum =
      (TI.map fun i => capOf (q (ix.key i))).sum + (TI.map fun i => u64At (q (ix.key i)) 16).sum := fun q => sum_map_add _ _ _
  rw [e post, e db, lk]; omega

/-- other programs keep a `g`-ledger (they can't write Core's accounts) -/
theorem capg_other {g : Acct → Nat} (hg : ∀ a b : Acct, a.data = b.data → g a = g b) {p q : Key} {db post : Db} (hq : q ≠ p)
    (h : OwnRule q db post) (L : CapG g p db) : CapG g p post := by
  intro d hD fs nfs hfs
  have keep : ∀ k, (post k).owner = p → rd (post k).data 0 4 ≠ 0 → (post k).data = (db k).data ∧ (db k).owner = p := by
    intro k ho hm
    by_cases o : (db k).owner = p
    · exact ⟨(h.keep hq o).2, o⟩
    · exact absurd (rd_zero (h.newly ho o) 4 0) hm
  have kd := keep d hD.1 (by rw [hD.2.2]; simp [DEX])
  have pre : ∀ f ∈ fs, (post f).data = (db f).data ∧ isPflA p (db f) ∧ keyAt (db f) 24 = d := fun f hf => by
    have hP := (hfs f hf).1
    have kf := keep f hP.1 (by rw [hP.2.2]; simp [PFL])
    refine ⟨kf.1, ⟨kf.2, kf.1 ▸ hP.2.1, kf.1 ▸ hP.2.2⟩, ?_⟩
    have := (hfs f hf).2; simp only [keyAt, kf.1] at this ⊢; exact this
  have Lp := L d ⟨kd.2, kd.1 ▸ hD.2.1, kd.1 ▸ hD.2.2⟩ fs nfs fun f hf => ⟨(pre f hf).2.1, (pre f hf).2.2⟩
  have : (fs.map fun f => g (post f)) = (fs.map fun f => g (db f)) := List.map_congr_left fun f hf => hg _ _ (pre f hf).1
  rw [this]; simp only [u64At, kd.1]; exact Lp

theorem sum_erase (g : Key → Nat) : ∀ {rs : List Key} {r : Key}, r ∈ rs → (rs.map g).sum = g r + ((rs.erase r).map g).sum
  | x :: xs, r, h => by
    by_cases hx : x = r
    · subst hx; simp
    · have : r ∈ xs := (List.mem_cons.1 h).resolve_left (Ne.symm hx)
      simp only [List.erase_cons, beq_iff_eq, hx, if_false, List.map_cons, List.sum_cons, sum_erase g this]; omega

end Proofs
