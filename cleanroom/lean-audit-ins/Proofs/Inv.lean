import Proofs.Run
/-! The invariant `Inv` (ledger + pools hold lamports + live receipts name pools): generic steps. -/
namespace Proofs
open Svm Impl Audit

/-- an account the module owns after a CPI was the module's before it, with the same data -/
theorem back {p : Key} {d1 post : Db} (P : Post p d1 post) {k : Key} (ho : (post k).owner = p) (hm : rd (post k).data 0 4 ≠ 0) :
    (d1 k).owner = p ∧ (post k).data = (d1 k).data := by
  by_cases h : (d1 k).owner = p
  · exact ⟨h, (P.keep k h).2⟩
  · exact absurd (rd_zero _ (P.newly k ho h) 4 0) hm

/-- the invariant survives a CPI into another program -/
theorem inv_post {p : Key} {d1 post : Db} (P : Post p d1 post) (I : Inv p d1) : Inv p post := by
  obtain ⟨L, hl, hr⟩ := I
  have poolB : ∀ q, isPool p (post q) → isPool p (d1 q) ∧ (d1 q).lamports ≤ (post q).lamports := fun q ⟨a, b, c⟩ => by
    obtain ⟨o, e⟩ := back P a (by rw [c]; simp [POOL])
    rw [e] at b c; exact ⟨⟨o, b, c⟩, P.lam q o⟩
  refine ⟨P.ledger L, fun q hq => Nat.lt_of_lt_of_le (hl q (poolB q hq).1) (poolB q hq).2, fun r q ⟨a, b, c, d⟩ => ?_⟩
  obtain ⟨o, e⟩ := back P a (by rw [c]; simp [RECPT])
  simp only [keyAt, e] at b c d
  have hp := hr r q ⟨o, b, c, d⟩
  obtain ⟨o', e'⟩ := P.keep q hp.1
  exact ⟨o', by rw [e']; exact hp.2.1, by rw [e']; exact hp.2.2⟩

/-- ONE RECEIPT AND ITS POOL CHANGE (as `ledger_two`), lamports untouched: the invariant survives -/
theorem inv_two {p : Key} {d d' : Db} {r p0 : Key} (L : Ledger p d → Ledger p d')
    (fr : ∀ k, k ≠ r → k ≠ p0 → d' k = d k)
    (own : ∀ k, (d' k).owner = (d k).owner) (sz : ∀ k, (d' k).data.size = (d k).data.size)
    (lam : ∀ k, (d' k).lamports = (d k).lamports)
    (lr : (d r).data.size = 136) (hP0 : isPool p (d p0))
    (pm : rd (d' p0).data 0 4 = rd (d p0).data 0 4)
    (hr : ∀ q, isRec p q (d' r) → q = p0) : Inv p d → Inv p d' := by
  intro ⟨Ld, hl, hrf⟩
  have rp : r ≠ p0 := fun h => by subst h; have := hP0.2.1; omega
  have pf : ∀ q, isPool p (d q) → isPool p (d' q) := fun q ⟨a, b, c⟩ => by
    by_cases h1 : q = r
    · subst h1; omega
    · by_cases h2 : q = p0
      · subst h2; exact ⟨(own q).trans a, by rw [sz]; exact b, by rw [pm]; exact c⟩
      · rw [fr q h1 h2]; exact ⟨a, b, c⟩
  have pb : ∀ q, isPool p (d' q) → isPool p (d q) := fun q ⟨a, b, c⟩ => by
    by_cases h1 : q = r
    · subst h1; rw [sz] at b; omega
    · by_cases h2 : q = p0
      · subst h2; exact hP0
      · rw [fr q h1 h2] at a b c; exact ⟨a, b, c⟩
  refine ⟨L Ld, fun q hq => by rw [lam]; exact hl q (pb q hq), fun k q hk => ?_⟩
  by_cases h1 : k = r
  · subst h1; rw [hr q hk]; exact pf p0 hP0
  · by_cases h2 : k = p0
    · subst h2; have := hk.2.1; rw [sz] at this; have := hP0.2.1; omega
    · rw [fr k h1 h2] at hk; exact pf q (hrf k q hk)

end Proofs
