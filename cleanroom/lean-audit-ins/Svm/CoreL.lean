import Svm.Core
import Svm.BytesL
/-! Generic lemmas about declared handlers (not audited). -/
namespace Svm

def Ok (ix : Ix) (db : Db) (cs : List (C × Nat)) : Prop := ∀ c ∈ cs, evalC ix db c.1 = true

theorem firstFail_none {ix db} : ∀ {cs}, firstFail ix db cs = none → Ok ix db cs
  | [], _ => by simp [Ok]
  | (c, k) :: cs, h => by
    unfold firstFail at h; split at h
    · intro x hx; cases hx with
      | head => assumption
      | tail _ hx => exact firstFail_none h x hx
    · cases h

theorem firstFail_of {ix db} : ∀ {cs : List (C × Nat)}, (∀ c ∈ cs, evalC ix db c.1 = true) → firstFail ix db cs = none
  | [], _ => rfl
  | (c, k) :: cs, h => by
    unfold firstFail; rw [if_pos (h _ List.mem_cons_self)]; exact firstFail_of fun x hx => h x (List.mem_cons_of_mem _ hx)


/-- a successful run passed its checks; its result is the effects, possibly followed by a CPI into another program -/
theorem run_ok {Wd : World} {h : H} {ix : Ix} {db post : Db} (r : run Wd h ix db = .ok post) :
    Ok ix db h.checks ∧ (post = applyE ix db h.effs (base h ix db) ∨
      ∃ g t accs n ds, h.cpi = some (g, t, accs, n, ds) ∧ ix.key t ≠ ix.prog ∧ OwnRule (ix.key t) (applyE ix db h.effs (base h ix db)) post) := by
  unfold run at r; split at r
  · cases r
  · next hf => refine ⟨firstFail_none hf, ?_⟩
               split at r
               · cases r; exact .inl rfl
               · next g t accs n ds hc =>
                 split at r
                 · split at r
                   · cases r
                   · next hne => exact .inr ⟨g, t, accs, n, ds, hc, hne, (Wd _).2 _ _ _ r⟩
                 · cases r; exact .inl rfl

/-- the effect list's account indices -/
def E.idx : E → Nat
  | .put i _ _ _ => i
  | .lam i _ => i

theorem ap1_owner (ix : Ix) (db0 : Db) (e : E) (db : Db) (k : Key) : (ap1 ix db0 e db k).owner = (db k).owner := by
  cases e <;> simp only [ap1, upd] <;> split <;> simp_all
theorem ap1_size (ix : Ix) (db0 : Db) (e : E) (db : Db) (k : Key) : (ap1 ix db0 e db k).data.size = (db k).data.size := by
  cases e <;> simp only [ap1, upd] <;> split <;> simp_all
theorem ap1_frame (ix : Ix) (db0 : Db) (e : E) (db : Db) (k : Key) (h : ix.key e.idx ≠ k) : ap1 ix db0 e db k = db k := by
  cases e <;> simp only [ap1, upd, E.idx] at h ⊢ <;> simp [Ne.symm h]
theorem ap1_data (ix : Ix) (db0 : Db) (e : E) (db : Db) (k : Key) (h : ∀ i o w v, e = .put i o w v → ix.key i ≠ k) :
    (ap1 ix db0 e db k).data = (db k).data := by
  cases e with
  | put i o w v => simp only [ap1, upd]; simp [Ne.symm (h i o w v rfl)]
  | lam i v => simp only [ap1, upd]; split <;> simp_all

theorem applyE_owner (ix : Ix) (db0 : Db) : ∀ es db k, (applyE ix db0 es db k).owner = (db k).owner
  | [], _, _ => rfl
  | e :: es, db, k => (applyE_owner ix db0 es _ k).trans (ap1_owner ix db0 e db k)
theorem applyE_size (ix : Ix) (db0 : Db) : ∀ es db k, (applyE ix db0 es db k).data.size = (db k).data.size
  | [], _, _ => rfl
  | e :: es, db, k => (applyE_size ix db0 es _ k).trans (ap1_size ix db0 e db k)
/-- accounts no effect names are untouched -/
theorem applyE_frame (ix : Ix) (db0 : Db) : ∀ es db k, (∀ e ∈ es, ix.key e.idx ≠ k) → applyE ix db0 es db k = db k
  | [], _, _, _ => rfl
  | e :: es, db, k, h => (applyE_frame ix db0 es _ k fun e he => h e (List.mem_cons_of_mem _ he)).trans
      (ap1_frame ix db0 e db k (h e List.mem_cons_self))
/-- accounts no data effect names keep their data -/
theorem applyE_data (ix : Ix) (db0 : Db) : ∀ es db k, (∀ e ∈ es, ∀ i o w v, e = .put i o w v → ix.key i ≠ k) →
    (applyE ix db0 es db k).data = (db k).data
  | [], _, _, _ => rfl
  | e :: es, db, k, h => (applyE_data ix db0 es _ k fun e he => h e (List.mem_cons_of_mem _ he)).trans
      (ap1_data ix db0 e db k (h e List.mem_cons_self))

/-- data effects leave every account's lamports -/
theorem applyE_lam (ix : Ix) (db0 : Db) : ∀ es db k, (∀ e ∈ es, ∃ i o w v, e = .put i o w v) →
    (applyE ix db0 es db k).lamports = (db k).lamports
  | [], _, _, _ => rfl
  | e :: es, db, k, h => by
    obtain ⟨i, o, w, v, rfl⟩ := h e List.mem_cons_self
    rw [applyE, applyE_lam ix db0 es _ k fun e he => h e (List.mem_cons_of_mem _ he)]
    simp only [ap1, upd]; split <;> simp_all

/-! THE READ-OFF: the field (i, o, w) after the effects is the last write to it (or the pre-state field). -/
inductive Lk | hit (v : V) | miss | stuck

def lk1 (i o w : Nat) : E → Lk
  | .put i' o' w' v => if i' = i ∧ o' = o ∧ w' = w then .hit v else if i' ≠ i ∨ o' + w' ≤ o ∨ o + w ≤ o' then .miss else .stuck
  | .lam _ _ => .miss

def lk (i o w : Nat) : List E → Lk
  | [] => .miss
  | e :: es => match lk i o w es with
    | .miss => lk1 i o w e
    | r => r

/-- the effects' writes to other account indices name other accounts -/
def KeysOk (ix : Ix) (i : Nat) (es : List E) : Prop := ∀ e ∈ es, ∀ i' o' w' v, e = .put i' o' w' v → i' ≠ i → ix.key i' ≠ ix.key i

theorem lk1_miss (ix : Ix) (db0 : Db) (i o w : Nat) (e : E) (db : Db) (hk : ∀ i' o' w' v, e = .put i' o' w' v → i' ≠ i → ix.key i' ≠ ix.key i)
    (h : lk1 i o w e = .miss) : rd (ap1 ix db0 e db (ix.key i)).data o w = rd (db (ix.key i)).data o w := by
  cases e with
  | put i' o' w' v =>
    simp only [lk1] at h; split at h
    · cases h
    · split at h
      · next hd => simp only [ap1, upd]; split
                   · next he => rcases hd with hd | hd
                                · exact absurd he (hk _ _ _ _ rfl hd).symm
                                · simp only [he]; exact rd_wr_disj _ _ _ _ _ _ hd
                   · rfl
      · cases h
  | lam i' v => simp only [ap1, upd]; split <;> simp_all

theorem lk1_hit (ix : Ix) (db0 : Db) (i o w : Nat) (e : E) (db : Db) (v : V) (hs : o + w ≤ (db (ix.key i)).data.size)
    (h : lk1 i o w e = .hit v) : rd (ap1 ix db0 e db (ix.key i)).data o w = eval ix db0 v % 256 ^ w := by
  cases e with
  | put i' o' w' v' =>
    simp only [lk1] at h; split at h
    · next hq => obtain ⟨rfl, rfl, rfl⟩ := hq; cases h; simp only [ap1, upd, ite_true]; exact rd_wr_same _ _ _ _ hs
    · split at h <;> cases h
  | lam => cases h

theorem rd_miss (ix : Ix) (db0 : Db) (i o w : Nat) : ∀ es db, KeysOk ix i es → lk i o w es = .miss →
    rd (applyE ix db0 es db (ix.key i)).data o w = rd (db (ix.key i)).data o w
  | [], _, _, _ => rfl
  | e :: es, db, hk, h => by
    simp only [lk] at h
    cases h2 : lk i o w es <;> simp only [h2] at h <;> try cases h
    exact (rd_miss ix db0 i o w es _ (fun e he => hk e (List.mem_cons_of_mem _ he)) h2).trans
      (lk1_miss ix db0 i o w e db (hk e List.mem_cons_self) h)

theorem rd_hit (ix : Ix) (db0 : Db) (i o w : Nat) (v : V) : ∀ es db, KeysOk ix i es → lk i o w es = .hit v →
    o + w ≤ (db (ix.key i)).data.size → rd (applyE ix db0 es db (ix.key i)).data o w = eval ix db0 v % 256 ^ w
  | [], _, _, h, _ => by cases h
  | e :: es, db, hk, h, hs => by
    have hk' : KeysOk ix i es := fun e he => hk e (List.mem_cons_of_mem _ he)
    simp only [lk] at h
    cases h2 : lk i o w es <;> simp only [h2] at h
    · cases h; exact rd_hit ix db0 i o w _ es _ hk' h2 (by rw [ap1_size]; exact hs)
    · exact (rd_miss ix db0 i o w es _ hk' h2).trans (lk1_hit ix db0 i o w e db v hs h)
    · cases h

/-- effects that only write account `i` at offsets >= `b`: lower fields of every account are unchanged -/
theorem rd_low (ix : Ix) (db0 : Db) (i b : Nat) : ∀ es db, (∀ e ∈ es, ∃ o w v, e = .put i o w v ∧ b ≤ o) →
    ∀ k o w, o + w ≤ b → rd (applyE ix db0 es db k).data o w = rd (db k).data o w ∧
      (applyE ix db0 es db k).owner = (db k).owner ∧ (applyE ix db0 es db k).data.size = (db k).data.size
  | [], _, _, _, _, _, _ => ⟨rfl, rfl, rfl⟩
  | e :: es, db, h, k, o, w, hw => by
    obtain ⟨o', w', v, rfl, hb⟩ := h e List.mem_cons_self
    have ih := rd_low ix db0 i b es (ap1 ix db0 (.put i o' w' v) db) (fun e he => h e (List.mem_cons_of_mem _ he)) k o w hw
    simp only [applyE]; rw [ih.1, ih.2.1, ih.2.2, ap1_owner, ap1_size]
    refine ⟨?_, rfl, rfl⟩
    simp only [ap1, upd]; split
    · next he => subst he; exact rd_wr_disj _ _ _ _ _ _ (.inr (by omega))
    · rfl

/-! Lamports after the effects: the last lamport write to the account. -/
def lkL (i : Nat) : List E → Option V
  | [] => none
  | e :: es => match lkL i es with
    | some v => some v
    | none => match e with
      | .lam i' v => if i' = i then some v else none
      | .put .. => none

theorem lam_hit (ix : Ix) (db0 : Db) (i : Nat) (v : V) : ∀ es db, (∀ e ∈ es, ∀ i' v', e = .lam i' v' → i' ≠ i → ix.key i' ≠ ix.key i) →
    lkL i es = some v → (applyE ix db0 es db (ix.key i)).lamports = eval ix db0 v
  | [], _, _, h => by cases h
  | e :: es, db, hk, h => by
    have hk' := fun e he => hk e (List.mem_cons_of_mem _ he)
    simp only [lkL] at h
    cases h2 : lkL i es with
    | some v' => rw [h2] at h; cases h; exact lam_hit ix db0 i _ es _ hk' h2
    | none =>
      rw [h2] at h
      have keepL : ∀ db', (applyE ix db0 es db' (ix.key i)).lamports = (db' (ix.key i)).lamports := by
        intro db'; clear h hk; induction es generalizing db' with
        | nil => rfl
        | cons e' es' ih =>
          simp only [lkL] at h2; split at h2
          · cases h2
          · next h3 => simp only [applyE]
                       rw [ih (fun e he => hk' e (List.mem_cons_of_mem _ he)) h3]
                       cases e' with
                       | put => simp only [ap1, upd]; split <;> simp_all
                       | lam i' v' =>
                         simp only at h2; split at h2
                         · cases h2
                         · next hne => simp only [ap1, upd]; split
                                       · next he => exact absurd he.symm (hk' _ List.mem_cons_self _ _ rfl hne)
                                       · rfl
      simp only [applyE]; rw [keepL]
      cases e with
      | put => cases h
      | lam i' v' => simp only at h; split at h
                     · next he => cases h; subst he; simp [ap1, upd]
                     · cases h

theorem size_bytesOf (n : Nat) (fs : List (Nat × Nat × Nat)) : (bytesOf n fs).size = n := by
  unfold bytesOf
  suffices h : ∀ (fs : List (Nat × Nat × Nat)) (d : ByteArray), (fs.foldl (fun d f => wr d f.1 f.2.1 f.2.2) d).size = d.size by
    rw [h]; show (Array.replicate n (0 : UInt8)).size = n; simp
  intro fs; induction fs with
  | nil => intro d; rfl
  | cons f fs ih => intro d; simp only [List.foldl_cons]; rw [ih, size_wr]

/-- effects on accounts 0 / 1 only, with distinct keys: writes to the other index name the other account -/
theorem keysOk01 (ix : Ix) (es : List E) (h : ∀ e ∈ es, e.idx = 0 ∨ e.idx = 1) (hk : ix.key 0 ≠ ix.key 1) (i : Nat)
    (hi : i = 0 ∨ i = 1) : KeysOk ix i es := by
  intro e he i' o' w' v hev hne
  have := h e he; subst hev; simp only [E.idx] at this
  rcases this with rfl | rfl <;> rcases hi with rfl | rfl <;> first | exact absurd rfl hne | exact hk | exact Ne.symm hk

/-! The runtime ownership rule seen from a program `p ≠ q`. -/
theorem OwnRule.keep {q db post} (h : OwnRule q db post) {p : Key} (hq : q ≠ p) {k : Key} (hk : (db k).owner = p) :
    (post k).owner = p ∧ (post k).data = (db k).data ∧ (db k).lamports ≤ (post k).lamports := by
  have := (h k).1 (by rw [hk]; exact Ne.symm hq); exact ⟨this.1.trans hk, this.2.1, this.2.2⟩

theorem OwnRule.newly {q db post} (h : OwnRule q db post) {p : Key} {k : Key} (hk : (post k).owner = p) (hn : (db k).owner ≠ p) :
    ∀ j, bt (post k).data j = 0 :=
  (h k).2 (by rw [hk]; exact Ne.symm hn)

end Svm
