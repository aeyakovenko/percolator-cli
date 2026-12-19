import Audit.Promises
import Svm.CoreL
/-! The share ledger: monotone steps, steps of other programs (ownership rule), one receipt + its pool. -/
namespace Proofs
open Svm Impl Audit

theorem rd_zero (d : ByteArray) (h : ∀ j, bt d j = 0) : ∀ w o, rd d o w = 0
  | 0, _ => rfl
  | w + 1, o => by simp only [rd, h, rd_zero d h w]

theorem sum_le (f g : Key → Nat) : ∀ rs : List Key, (∀ x ∈ rs, f x ≤ g x) → (rs.map f).sum ≤ (rs.map g).sum
  | [], _ => Nat.le_refl _
  | x :: xs, h => by
    simp only [List.map_cons, List.sum_cons]
    exact Nat.add_le_add (h x List.mem_cons_self) (sum_le f g xs fun y hy => h y (List.mem_cons_of_mem _ hy))

theorem sum_erase (f : Key → Nat) : ∀ {rs : List Key} {r : Key}, r ∈ rs → (rs.map f).sum = f r + ((rs.erase r).map f).sum
  | x :: xs, r, h => by
    by_cases hx : x = r
    · subst hx; simp
    · have : r ∈ xs := (List.mem_cons.1 h).resolve_left (Ne.symm hx)
      simp [hx, sum_erase f this]; omega

theorem sum_congr (f g : Key → Nat) : ∀ {rs : List Key}, (∀ x ∈ rs, f x = g x) → (rs.map f).sum = (rs.map g).sum
  | [], _ => rfl
  | x :: xs, h => by
    simp only [List.map_cons, List.sum_cons]
    rw [h x List.mem_cons_self, sum_congr f g (fun y hy => h y (List.mem_cons_of_mem _ hy))]

/-- a step where every live receipt / pool afterwards was one before, with no more shares / no smaller total -/
theorem ledger_mono {p : Key} {d d' : Db} (hr : ∀ k q, isRec p q (d' k) → isRec p q (d k) ∧ sh (d' k) ≤ sh (d k))
    (hp : ∀ q, isPool p (d' q) → isPool p (d q) ∧ tot (d q) ≤ tot (d' q)) : Ledger p d → Ledger p d' := by
  intro L q hq rs nd hrs
  have := L q (hp q hq).1 rs nd fun r hr' => (hr r q (hrs r hr')).1
  have := sum_le (fun r => sh (d' r)) (fun r => sh (d r)) rs fun r hr' => (hr r q (hrs r hr')).2
  have := (hp q hq).2; omega

/-- a step of another program (ownership rule) keeps the ledger -/
theorem ledger_rule {p q : Key} {d d' : Db} (h : OwnRule q d d') (hq : q ≠ p) : Ledger p d → Ledger p d' := by
  apply ledger_mono
  · intro k q' ⟨ho, hs, hm, hk⟩
    by_cases hd : (d k).owner = p
    · obtain ⟨_, e, -⟩ := h.keep hq hd; simp only [keyAt, sh, e] at hs hm hk ⊢; exact ⟨⟨hd, hs, hm, hk⟩, Nat.le_refl _⟩
    · have := rd_zero _ (h.newly ho hd) 4 0; rw [this] at hm; simp [RECPT] at hm
  · intro q' ⟨ho, hs, hm⟩
    by_cases hd : (d q').owner = p
    · obtain ⟨_, e, -⟩ := h.keep hq hd; simp only [tot, e] at hs hm ⊢; exact ⟨⟨hd, hs, hm⟩, Nat.le_refl _⟩
    · have := rd_zero _ (h.newly ho hd) 4 0; rw [this] at hm; simp [POOL] at hm

/-- ONE RECEIPT AND ITS POOL CHANGE (everything else framed): the receipt's growth within the pool's growth -/
theorem ledger_two (p : Key) (d d' : Db) (r p0 : Key)
    (fr : ∀ k, k ≠ r → k ≠ p0 → d' k = d k)
    (own : ∀ k, (d' k).owner = (d k).owner) (sz : ∀ k, (d' k).data.size = (d k).data.size)
    (lr : (d r).data.size = 136) (lp : 168 ≤ (d p0).data.size)
    (pm : rd (d' p0).data 0 4 = rd (d p0).data 0 4)
    (hr : ∀ q, isRec p q (d' r) → q = p0)
    (vc : sh (d' r) + tot (d p0) ≤ (if isRec p p0 (d r) then sh (d r) else 0) + tot (d' p0)) :
    Ledger p d → Ledger p d' := by
  intro L q hq rs nd hrs
  have rp : r ≠ p0 := fun h => by subst h; omega
  have keep : ∀ x ∈ rs, x ≠ r → d' x = d x ∧ isRec p q (d x) := by
    intro x hx hxr
    have hxp : x ≠ p0 := fun h => by subst h; have := (hrs _ hx).2.1; rw [sz] at this; omega
    have e := fr x hxr hxp; exact ⟨e, e ▸ hrs x hx⟩
  have hpr : q ≠ r := fun h => by subst h; have := hq.2.1; rw [sz] at this; omega
  have hp0 : isPool p (d q) := by
    by_cases h : q = p0
    · subst h; obtain ⟨a, b, c⟩ := hq; exact ⟨own q ▸ a, sz q ▸ b, pm ▸ c⟩
    · exact fr q hpr h ▸ hq
  let rs' := rs.erase r
  have nd' : rs'.Nodup := nd.erase r
  have mem' : ∀ x ∈ rs', x ≠ r ∧ x ∈ rs := fun x hx => (List.Nodup.mem_erase_iff nd).1 hx
  have sum' : (rs'.map fun x => sh (d' x)).sum = (rs'.map fun x => sh (d x)).sum :=
    sum_congr _ _ fun x hx => by simp [(keep x (mem' x hx).2 (mem' x hx).1).1]
  have L' : (rs'.map fun x => sh (d x)).sum ≤ tot (d q) := L q hp0 rs' nd' fun x hx => (keep x (mem' x hx).2 (mem' x hx).1).2
  have Lr : isRec p q (d r) → (rs'.map fun x => sh (d x)).sum + sh (d r) ≤ tot (d q) := fun hrp => by
    have := L q hp0 (r :: rs') (List.nodup_cons.2 ⟨nd.not_mem_erase, nd'⟩)
      (fun x hx => by rcases List.mem_cons.1 hx with h | h; exact h ▸ hrp; exact (keep x (mem' x h).2 (mem' x h).1).2)
    simp only [List.map_cons, List.sum_cons] at this; omega
  by_cases hin : r ∈ rs
  · have hq' := hr q (hrs r hin); subst hq'
    rw [sum_erase _ hin, sum']
    by_cases hrec : isRec p q (d r)
    · rw [if_pos hrec] at vc; have := Lr hrec; omega
    · rw [if_neg hrec] at vc; omega
  · have e : rs' = rs := List.erase_of_not_mem hin
    rw [← e, sum']
    by_cases h : q = p0
    · subst h; by_cases hrec : isRec p q (d r)
      · rw [if_pos hrec] at vc; have := Lr hrec; omega
      · rw [if_neg hrec] at vc; omega
    · have : tot (d' q) = tot (d q) := by simp [fr q hpr h]
      omega

end Proofs
