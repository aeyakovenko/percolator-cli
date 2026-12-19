import Proofs.Arith
/-! A handler run seen from Core: the dispatch, the effects `d1`, then (maybe) a CPI that keeps Core's accounts. -/
namespace Proofs
open Svm Impl Audit

structure Post (p : Key) (d1 post : Db) : Prop where
  keep : ∀ k, (d1 k).owner = p → (post k).owner = p ∧ (post k).data = (d1 k).data
  newly : ∀ k, (post k).owner = p → (d1 k).owner ≠ p → ∀ j, bt (post k).data j = 0

theorem post_of_run {Wd : World} {h : H} {ix : Ix} {db post : Db} (r : run Wd h ix db = .ok post) :
    Ok ix db h.checks ∧ Post ix.prog (applyE ix db h.effs db) post ∧ (h.cpi = none → post = applyE ix db h.effs db) := by
  obtain ⟨ok, hp⟩ := run_ok r
  refine ⟨ok, ?_, fun hn => ?_⟩
  · rcases hp with rfl | ⟨g, t, accs, n, ds, _, hne, hr⟩
    · exact ⟨fun k hk => ⟨hk, rfl⟩, fun k a b => absurd a b⟩
    · exact ⟨fun k hk => hr.keep hne hk, fun k a b => hr.newly a b⟩
  · rcases hp with h1 | ⟨g, t, accs, n, ds, hc, _, _⟩
    · exact h1
    · rw [hn] at hc; cases hc

/-- the dispatch: a passing Core run is the run of the handler its first byte names -/
theorem core_run {W : World} {ix : Ix} {db post : Db} (r : core W ix db = .ok post) :
    (opOf ix = 1 ∧ run W deposit ix db = .ok post) ∨ (opOf ix = 4 ∧ run W oracle ix db = .ok post) ∨
    (opOf ix = 7 ∧ run W withdraw7 ix db = .ok post) ∨ (opOf ix = 12 ∧ run W liquidate ix db = .ok post) ∨
    (opOf ix = 23 ∧ run W trade ix db = .ok post) := by
  unfold core at r; split at r
  · cases r
  · simp only [opOf]; split at r <;> simp_all

theorem keyAt_eq {a : Acct} {o : Nat} {k : Key} (h : rd a.data o 32 = k.toNat) : keyAt a o = k := by
  simp only [keyAt, h, BitVec.ofNat_toNat, BitVec.setWidth_eq]

theorem signs_of {ix : Ix} {i : Nat} (hs : ix.signer.getD i false = true) (hi : i < ix.keys.size) : ix.signs (ix.key i) := by
  refine ⟨i, ?_, ?_⟩
  · simp [Ix.key, Array.getD, hi]
  · simp only [Array.getD] at hs; split at hs
    · next h => simp only [Array.getElem?_eq_getElem h, Option.some.injEq]; exact hs
    · cases hs

/-- a Core account after the run: owner, data as after the effects -/
theorem acct_post {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db) (P : Post p d1 post)
    {k : Key} (ho : (db k).owner = p) : (post k).owner = p ∧ (post k).data = (d1 k).data := by
  have o1 : (d1 k).owner = p := by rw [hd, applyE_owner]; exact ho
  exact P.keep k o1

/-- the leg reads only bytes 144, 145, 192, 200 -/
theorem leg_eq {a b : Acct} (h1 : rd a.data 144 1 = rd b.data 144 1) (h2 : rd a.data 145 1 = rd b.data 145 1)
    (h3 : rd a.data 192 8 = rd b.data 192 8) (h4 : rd a.data 200 8 = rd b.data 200 8) (px : Nat) :
    gainOf a px = gainOf b px ∧ lossOf a px = lossOf b px ∧ notl a px = notl b px := by
  simp only [gainOf, lossOf, notl, qtyOf, entOf, u64At, h1, h2, h3, h4, and_self]

theorem nodup_ne {ix : Ix} {db : Db} {n : Nat} (h : evalC ix db (.nodup n) = true) {i j : Nat} (hi : i < n) (hj : j < n)
    (hij : i ≠ j) : ix.key i ≠ ix.key j := by
  simp only [evalC, List.all_eq_true, List.mem_range, Bool.or_eq_true, beq_iff_eq, bne_iff_ne, ne_eq] at h
  exact (h i hi j hj).resolve_left hij

/-- a fresh-oracle pair of checks, read -/
theorem fresh_of {ix : Ix} {db : Db} {m : Nat} (h1 : evalC ix db (.noCarry (u64 m 88) (u64 m 112)) = true)
    (h2 : evalC ix db (.le .slot (.add (u64 m 88) (u64 m 112))) = true) : FreshAt (db (ix.key m)) ix.slot := by
  simp only [evalC, decide_eq_true_eq] at h1 h2; rw [ev_add h1] at h2; simpa [FreshAt, u64At, eval, u64] using h2

/-- effects on the account indices `S`, whose keys are distinct -/
theorem keysOkS (ix : Ix) (es : List E) (S : List Nat) (h : ∀ e ∈ es, e.idx ∈ S)
    (hk : ∀ i ∈ S, ∀ j ∈ S, i ≠ j → ix.key i ≠ ix.key j) (i : Nat) (hi : i ∈ S) : KeysOk ix i es := by
  intro e he i' o' w' v hev hne
  have := h e he; subst hev; simp only [E.idx] at this; exact hk i' this i hi hne

theorem frameS (ix : Ix) (db : Db) (es : List E) (S : List Nat) (h : ∀ e ∈ es, e.idx ∈ S) (k : Key)
    (hk : ∀ i ∈ S, ix.key i ≠ k) : applyE ix db es db k = db k :=
  applyE_frame ix db es db k fun e he => hk _ (h e he)

theorem rd_zero {d : ByteArray} (h : ∀ j, bt d j = 0) : ∀ w o, rd d o w = 0
  | 0, _ => rfl
  | w + 1, o => by simp only [rd, h, rd_zero h w]

/-- the books after a step that keeps Core's accounts other than its own Dex (account 0) and hands new accounts zeroed -/
theorem books_step {p : Key} {db post : Db} (B : Books p db) (k0 : Key)
    (newly : ∀ k, (post k).owner = p → (db k).owner ≠ p → ∀ j, bt (post k).data j = 0)
    (h0 : isDexA p (post k0) → u64At (post k0) 96 + u64At (post k0) 104 ≤ u64At (post k0) 88)
    (hfr : ∀ k, k ≠ k0 → (db k).owner = p → isDexA p (post k) → (post k).owner = p ∧ (post k).data = (db k).data) :
    Books p post := by
  intro d hD
  by_cases e : d = k0
  · subst e; exact h0 hD
  · by_cases o : (db d).owner = p
    · obtain ⟨-, hdat⟩ := hfr d e o hD
      have := B d ⟨o, hdat ▸ hD.2.1, hdat ▸ hD.2.2⟩
      simpa only [u64At, hdat] using this
    · have := hD.2.2; rw [rd_zero (newly d hD.1 o)] at this; simp [DEX] at this

/-! THE GENERIC FRAME of a declared handler writing account indices `S`: an account no index names keeps owner and data;
so a changed Core account is one of `S`, and the books survive when the written accounts other than the Dex (index 0)
are not Dexes after. -/
theorem untouched {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} {S : List Nat} (hd : d1 = applyE ix db es db)
    (P : Post p d1 post) (hS : ∀ e ∈ es, e.idx ∈ S) {k : Key} (ho : (db k).owner = p) (hk : ∀ i ∈ S, ix.key i ≠ k) :
    (post k).owner = p ∧ (post k).data = (db k).data := by
  have e : d1 k = db k := hd ▸ frameS ix db es S hS k hk
  have := P.keep k (e ▸ ho); rw [e] at this; exact this

theorem changed_in {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} {S : List Nat} (hd : d1 = applyE ix db es db)
    (P : Post p d1 post) (hS : ∀ e ∈ es, e.idx ∈ S) {k : Key} (ho : (db k).owner = p) (hne : (post k).data ≠ (db k).data) :
    ∃ i ∈ S, ix.key i = k :=
  Classical.byContradiction fun h => hne (untouched hd P hS ho fun i hi e => h ⟨i, hi, e⟩).2

theorem books_of {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} {S : List Nat} (hd : d1 = applyE ix db es db)
    (P : Post p d1 post) (hS : ∀ e ∈ es, e.idx ∈ S) (B : Books p db)
    (h0 : isDexA p (post (ix.key 0)) → u64At (post (ix.key 0)) 96 + u64At (post (ix.key 0)) 104 ≤ u64At (post (ix.key 0)) 88)
    (hmag : ∀ i ∈ S, ix.key i ≠ ix.key 0 → rd (post (ix.key i)).data 0 4 ≠ DEX) : Books p post := by
  refine books_step B (ix.key 0) (fun k a b => P.newly k a (by rw [hd, applyE_owner]; exact b)) h0 fun k e0 o hD => ?_
  by_cases h : ∃ i ∈ S, ix.key i = k
  · obtain ⟨i, hi, rfl⟩ := h; exact absurd hD.2.2 (hmag i hi e0)
  · exact untouched hd P hS o fun i hi e => h ⟨i, hi, e⟩

end Proofs
