import Proofs.Ledger
/-! A handler run, seen from the module: the effects `d1`, then (maybe) a CPI that keeps the module's accounts. -/
namespace Proofs
open Svm Impl Audit

structure Post (p : Key) (d1 post : Db) : Prop where
  keep : ∀ k, (d1 k).owner = p → (post k).owner = p ∧ (post k).data = (d1 k).data
  lam : ∀ k, (d1 k).owner = p → (d1 k).lamports ≤ (post k).lamports
  newly : ∀ k, (post k).owner = p → (d1 k).owner ≠ p → ∀ j, bt (post k).data j = 0
  ledger : Ledger p d1 → Ledger p post

theorem post_of_run_b {Wd : World} {h : H} {ix : Ix} {db post : Db} (r : run Wd h ix db = .ok post) :
    Ok ix db h.checks ∧ Post ix.prog (applyE ix db h.effs (base h ix db)) post ∧
      (h.cpi = none → post = applyE ix db h.effs (base h ix db)) := by
  obtain ⟨ok, hp⟩ := run_ok r
  refine ⟨ok, ?_, fun hn => ?_⟩
  · rcases hp with rfl | ⟨g, t, accs, n, ds, _, hne, hr⟩
    · exact ⟨fun k hk => ⟨hk, rfl⟩, fun k _ => Nat.le_refl _, fun k a b => absurd a b, id⟩
    · exact ⟨fun k hk => ⟨(hr.keep hne hk).1, (hr.keep hne hk).2.1⟩, fun k hk => (hr.keep hne hk).2.2,
        fun k a b => hr.newly a b, ledger_rule hr hne⟩
  · rcases hp with h1 | ⟨g, t, accs, n, ds, hc, _, _⟩
    · exact h1
    · rw [hn] at hc; cases hc

/-- a handler that creates no account: its effects start from the pre-state -/
theorem post_of_run {Wd : World} {h : H} {ix : Ix} {db post : Db} (r : run Wd h ix db = .ok post) (hc : h.create = none := by rfl) :
    Ok ix db h.checks ∧ Post ix.prog (applyE ix db h.effs db) post ∧ (h.cpi = none → post = applyE ix db h.effs db) := by
  have e : base h ix db = db := by unfold base; rw [hc]
  have := post_of_run_b r; rw [e] at this; exact this

theorem live_iff {p : Key} {a : Acct} : live p a ↔ a.owner = p ∧ a.data.size = 136 ∧ rd a.data 0 4 = RECPT := by
  simp [live, isRec]

theorem keyAt_eq {a : Acct} {o : Nat} {k : Key} (h : rd a.data o 32 = k.toNat) : keyAt a o = k := by
  simp only [keyAt, h, BitVec.ofNat_toNat, BitVec.setWidth_eq]

theorem signs_of {ix : Ix} {i : Nat} (hs : ix.signer.getD i false = true) (hi : i < ix.keys.size) : ix.signs (ix.key i) := by
  refine ⟨i, ?_, ?_⟩
  · simp [Ix.key, Array.getD, hi]
  · simp only [Array.getD] at hs; split at hs
    · next h => simp only [Array.getElem?_eq_getElem h, Option.some.injEq]; exact hs
    · cases hs

/-- the module accounts other than 0 / 1 keep their bytes (effects on 0 / 1 only) -/
theorem frame01 {p : Key} {ix : Ix} {db d1 post : Db} (es : List E) (hd : d1 = applyE ix db es db)
    (h : ∀ e ∈ es, e.idx = 0 ∨ e.idx = 1) (P : Post p d1 post) :
    ∀ k, (db k).owner = p → k ≠ ix.key 0 → k ≠ ix.key 1 → (post k).data = (db k).data := by
  intro k ho h0 h1
  have e : d1 k = db k := hd ▸ applyE_frame ix db es db k fun e he => by
    rcases h e he with x | x <;> rw [x]
    · exact Ne.symm h0
    · exact Ne.symm h1
  rw [(P.keep k (e ▸ ho)).2, e]

/-- a module account other than 0 / 1 is unchanged in data and owner -/
theorem other01 {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db)
    (h : ∀ e ∈ es, e.idx = 0 ∨ e.idx = 1) (P : Post p d1 post) {k : Key} (ho : (db k).owner = p)
    (h0 : k ≠ ix.key 0) (h1 : k ≠ ix.key 1) : (post k).data = (db k).data ∧ (post k).owner = p := by
  have e : d1 k = db k := hd ▸ applyE_frame ix db es db k fun e he => by
    rcases h e he with x | x <;> rw [x]
    · exact Ne.symm h0
    · exact Ne.symm h1
  have := P.keep k (e ▸ ho); rw [e] at this; exact ⟨this.2, this.1⟩

/-- a module account seen after the run: owner, size, data as after the effects -/
theorem acct_post {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db) (P : Post p d1 post)
    {k : Key} (ho : (db k).owner = p) :
    (post k).owner = p ∧ (post k).data = (d1 k).data ∧ (post k).data.size = (db k).data.size := by
  have o1 : (d1 k).owner = p := by rw [hd, applyE_owner]; exact ho
  have := P.keep k o1
  exact ⟨this.1, this.2, by rw [this.2, hd, applyE_size]⟩

end Proofs
