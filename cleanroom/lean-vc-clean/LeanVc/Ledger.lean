import LeanVc.Decl
/-! The share ledger (ShareSum shape): for every pool p and every list of distinct live receipts naming p, the sum of
their shares is at most p's total. One generic step lemma: one receipt r and its pool p0 change, everything else is
framed; the step keeps the ledger if the receipt's growth is within the pool's growth (one linear VC). -/

namespace LeanVc

def POOL : Nat := 0x504F4F4C
def RECPT : Nat := 0x52435054

/-- layout: pool >= 168 bytes, magic u64 @0, total u64 @16; receipt = 136 bytes, magic @0, shares @8, pool key @16 -/
def isPool (prog : Key) (a : Acct) : Prop := a.owner = prog ∧ 168 ≤ a.data.size ∧ rd64 a.data 0 = POOL
def isRec (prog p : Key) (a : Acct) : Prop :=
  a.owner = prog ∧ a.data.size = 136 ∧ rd64 a.data 0 = RECPT ∧ rd64 a.data 16 = p.toNat
instance : Decidable (isRec prog p a) := by unfold isRec; infer_instance
def sh (db : Db) (r : Key) : Nat := rd64 (db r).data 8
def tot (db : Db) (p : Key) : Nat := rd64 (db p).data 16

def Ledger (prog : Key) (db : Db) : Prop :=
  ∀ p, isPool prog (db p) → ∀ rs : List Key, rs.Nodup → (∀ r ∈ rs, isRec prog p (db r)) → (rs.map (sh db)).sum ≤ tot db p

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

/-- ONE RECEIPT AND ITS POOL CHANGE (generic, proved once). -/
theorem ledger_two (prog : Key) (d d' : Db) (r p0 : Key)
    (fr : ∀ k, k ≠ r → k ≠ p0 → d' k = d k)
    (own : ∀ k, (d' k).owner = (d k).owner) (sz : ∀ k, (d' k).data.size = (d k).data.size)
    (lr : (d r).data.size = 136) (lp : 168 ≤ (d p0).data.size)
    (pm : rd64 (d' p0).data 0 = rd64 (d p0).data 0)
    (hr : ∀ q, isRec prog q (d' r) → q = p0)
    (vc : sh d' r + tot d p0 ≤ (if isRec prog p0 (d r) then sh d r else 0) + tot d' p0) :
    Ledger prog d → Ledger prog d' := by
  intro L p hp rs nd hrs
  have rp : r ≠ p0 := fun h => by subst h; omega
  -- every listed receipt other than r is untouched and was live before
  have keep : ∀ x ∈ rs, x ≠ r → d' x = d x ∧ isRec prog p (d x) := by
    intro x hx hxr
    have hxp : x ≠ p0 := fun h => by subst h; have := (hrs _ hx).2.1; rw [sz] at this; omega
    have e := fr x hxr hxp; exact ⟨e, e ▸ hrs x hx⟩
  have hpr : p ≠ r := fun h => by subst h; have := hp.2.1; rw [sz] at this; omega
  -- the pool was a pool before
  have hp0 : isPool prog (d p) := by
    by_cases h : p = p0
    · subst h; obtain ⟨a, b, c⟩ := hp; exact ⟨own p ▸ a, sz p ▸ b, pm ▸ c⟩
    · exact fr p hpr h ▸ hp
  let rs' := rs.erase r
  have nd' : rs'.Nodup := nd.erase r
  have mem' : ∀ x ∈ rs', x ≠ r ∧ x ∈ rs := fun x hx => (List.Nodup.mem_erase_iff nd).1 hx
  have sum' : (rs'.map (sh d')).sum = (rs'.map (sh d)).sum :=
    sum_congr _ _ fun x hx => by simp [sh, (keep x (mem' x hx).2 (mem' x hx).1).1]
  have L' : (rs'.map (sh d)).sum ≤ tot d p := L p hp0 rs' nd' fun x hx => (keep x (mem' x hx).2 (mem' x hx).1).2
  -- with r prepended (when r was live for p)
  have Lr : isRec prog p (d r) → (rs'.map (sh d)).sum + sh d r ≤ tot d p := fun hrp => by
    have := L p hp0 (r :: rs') (List.nodup_cons.2 ⟨nd.not_mem_erase, nd'⟩)
      (fun x hx => by rcases List.mem_cons.1 hx with h | h; exact h ▸ hrp; exact (keep x (mem' x h).2 (mem' x h).1).2)
    simp at this; omega
  by_cases hin : r ∈ rs
  · have hq := hr p (hrs r hin); subst hq
    rw [sum_erase _ hin, sum']
    by_cases hrec : isRec prog p (d r)
    · simp [hrec] at vc; have := Lr hrec; omega
    · simp [hrec] at vc; omega
  · have e : rs' = rs := List.erase_of_not_mem hin
    rw [← e, sum']
    by_cases h : p = p0
    · subst h; by_cases hrec : isRec prog p (d r)
      · simp [hrec] at vc; have := Lr hrec; omega
      · simp [hrec] at vc; omega
    · have : tot d' p = tot d p := by simp [tot, fr p hpr h]
      omega

end LeanVc
