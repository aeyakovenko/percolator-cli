import Audit.All
import Proofs.LegLedger
import Proofs.Main
import Proofs.W7
/-! THE HEADER LEDGER ACROSS THE WHOLE SLICE (refresh: lean-vc's rf_step; the five `core` ops: none writes a portfolio's
ledger fields), and op 7's IM promise with the ledger DISCHARGED. -/
namespace Proofs
open Svm Impl Audit

/-- a portfolio's ledger fields: header lockedMm / mm / im, and each leg's cachedMm / cachedIm / lockedMm -/
def ledgerOffs : List Nat := [16, 96, 104, 216, 224, 240, 320, 328, 344, 424, 432, 448, 528, 536, 552, 632, 640, 656, 736, 744, 760, 840, 848, 864, 944, 952, 968]

theorem leg_in (j : Nat) (hj : j < 8) (o : Nat) (ho : o = 72 ∨ o = 80 ∨ o = 96) : 144 + 104 * j + o ∈ ledgerOffs := by
  have : j = 0 ∨ j = 1 ∨ j = 2 ∨ j = 3 ∨ j = 4 ∨ j = 5 ∨ j = 6 ∨ j = 7 := by omega
  rcases this with rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl <;> rcases ho with rfl | rfl | rfl <;> decide

def isMiss : Lk → Bool
  | .miss => true
  | _ => false
theorem misses {i : Nat} {es : List E} (h : (ledgerOffs.all fun o => isMiss (lk i o 8 es)) = true) :
    ∀ o ∈ ledgerOffs, lk i o 8 es = .miss := by
  intro o ho; simp only [List.all_eq_true] at h; have := h o ho
  revert this; cases lk i o 8 es <;> simp [isMiss]

theorem ledger_of {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} {S : List Nat} (hd : d1 = applyE ix db es db)
    (P : Post p d1 post) (hS : ∀ e ∈ es, e.idx ∈ S) (h80 : ∀ e ∈ es, ∀ i o w v, e = .put i o w v → 80 ≤ o)
    (hl : ∀ e ∈ es, ∀ i v, e ≠ .lam i v) (L : LegLedger p db)
    (hw : ∀ i ∈ S, isPflA p (db (ix.key i)) → ∀ o ∈ ledgerOffs, rd (post (ix.key i)).data o 8 = rd (db (ix.key i)).data o 8) :
    LegLedger p post := by
  intro k hk
  have hk0 := ((shape_kept hd P h80 hl).2 k hk).1
  have eq : ∀ o ∈ ledgerOffs, rd (post k).data o 8 = rd (db k).data o 8 := by
    by_cases h : ∃ i ∈ S, ix.key i = k
    · obtain ⟨i, hi, rfl⟩ := h; exact hw i hi hk0
    · have := (untouched hd P hS hk0.1 fun i hi e => h ⟨i, hi, e⟩).2; intro o _; rw [this]
  have Lk := L k hk0
  have ls : ∀ o, o = 72 ∨ o = 80 ∨ o = 96 → legSum (post k) o = legSum (db k) o := fun o ho => by
    unfold legSum; exact congrArg List.sum (List.map_congr_left fun j hj => eq _ (leg_in j (List.mem_range.1 hj) o ho))
  simp only [u64At] at Lk ⊢
  rw [eq 96 (by decide), eq 104 (by decide), eq 16 (by decide), ls 72 (.inl rfl), ls 80 (.inr (.inl rfl)), ls 96 (.inr (.inr rfl))]
  exact Lk

theorem map_sum_le (f g : Nat → Nat) : ∀ l : List Nat, (∀ x ∈ l, f x ≤ g x) → (l.map f).sum ≤ (l.map g).sum
  | [], _ => Nat.le_refl _
  | x :: xs, h => by
    simp only [List.map_cons, List.sum_cons]
    exact Nat.add_le_add (h x List.mem_cons_self) (map_sum_le f g xs fun y hy => h y (List.mem_cons_of_mem _ hy))

/-- the faithful op 7's premise, from the ledger: the open legs' cached IM is at most the sum of all legs' -/
theorem header_of {a : Acct} (h : u64At a 104 = legSum a 80) : HeaderLedger a := by
  unfold HeaderLedger sum8; rw [h]; unfold legSum
  apply map_sum_le; intro j _
  split
  · exact Nat.le_refl _
  · exact Nat.zero_le _

theorem hw_pfl {p : Key} {ix : Ix} {db d1 post : Db} {es : List E} (hd : d1 = applyE ix db es db) (P : Post p d1 post) {i : Nat}
    (ho : (db (ix.key i)).owner = p) (K : KeysOk ix i es) (hm : (ledgerOffs.all fun o => isMiss (lk i o 8 es)) = true) :
    ∀ o ∈ ledgerOffs, rd (post (ix.key i)).data o 8 = rd (db (ix.key i)).data o 8 := fun o h => by
  rw [(acct_post hd P ho).2, hd]; exact rd_miss _ _ i o 8 _ _ K (misses hm o h)

theorem not_pfl {p : Key} {a : Acct} {m : Nat} (hm : rd a.data 0 4 = m) (hne : m ≠ PFL) : ¬ isPflA p a :=
  fun h => hne (hm.symm.trans h.2.2)

theorem dep_ledger {W : World} {ix : Ix} {db post : Db} (r : run W deposit ix db = .ok post) (L : LegLedger ix.prog db) :
    LegLedger ix.prog post := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db deposit.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ deposit.checks) => ok (c, e) m
  have k01 := nodup_ne (g (c := .nodup 6) (e := E_ALIAS) (by simp [deposit])) (i := 0) (j := 1) (by decide) (by decide) (by decide)
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [deposit])
  have hpf := g (c := isPfl 1) (e := E_MAGIC) (by simp [deposit])
  simp only [isDex, isPfl, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hpf
  refine ledger_of hd.symm P dep_idxS (low_ok (by decide)).1 (low_ok (by decide)).2 L fun i hi hp => ?_
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
  rcases hi with rfl | rfl
  · exact absurd hp (not_pfl hdx.2.2 (by decide))
  · exact hw_pfl hd.symm P hpf.1 (keysOk01 ix _ dep_idx k01 1 (.inr rfl)) (by decide)

theorem w7_ledger {W : World} {ix : Ix} {db post : Db} (r : run W withdraw7 ix db = .ok post) (L : LegLedger ix.prog db) :
    LegLedger ix.prog post := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db withdraw7.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ withdraw7.checks) => ok (c, e) m
  have k01 := nodup_ne (g (c := .nodup 7) (e := E_ALIAS) (by simp [withdraw7])) (i := 0) (j := 1) (by decide) (by decide) (by decide)
  have hm0 := g (c := magic 0 DEX) (e := E_MAGIC) (by simp [withdraw7])
  have ho1 := g (c := owned 1) (e := E_OWNER) (by simp [withdraw7])
  simp only [owned, magic, evalC, eval, beq_iff_eq, BitVec.toNat_inj] at hm0 ho1
  refine ledger_of hd.symm P w7_idxS (low_ok (by rw [w7_effs]; decide)).1 (low_ok (by rw [w7_effs]; decide)).2 L fun i hi hp => ?_
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
  rcases hi with rfl | rfl
  · exact absurd hp (not_pfl hm0 (by decide))
  · exact hw_pfl hd.symm P ho1 (keysOk01 ix _ w7_idx k01 1 (.inr rfl)) (by rw [w7_effs]; decide)

theorem orc_ledger {W : World} {ix : Ix} {db post : Db} (r : run W oracle ix db = .ok post) (L : LegLedger ix.prog db) :
    LegLedger ix.prog post := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db oracle.effs db = d1 at P
  have hmk := ok (isMkt 0, E_MAGIC) (by simp [oracle])
  simp only [isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hmk
  refine ledger_of hd.symm P orc_idxS (low_ok (by decide)).1 (low_ok (by decide)).2 L fun i hi hp => ?_
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hi; subst hi
  exact absurd hp (not_pfl hmk.2.2 (by decide))

theorem lq_ledger {W : World} {ix : Ix} {db post : Db} (r : run W liquidate ix db = .ok post) (L : LegLedger ix.prog db) :
    LegLedger ix.prog post := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db liquidate.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ liquidate.checks) => ok (c, e) m
  have nd := g (c := .nodup 4) (e := E_ALIAS) (by simp [liquidate])
  have hk : ∀ i ∈ [0, 1, 2], ∀ j ∈ [0, 1, 2], i ≠ j → ix.key i ≠ ix.key j := by
    intro i hi j hj hij; simp only [List.mem_cons, List.not_mem_nil, or_false] at hi hj
    exact nodup_ne nd (by omega) (by omega) hij
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [liquidate])
  have hmk := g (c := isMkt 1) (e := E_MAGIC) (by simp [liquidate])
  have hpf := g (c := isPfl 2) (e := E_MAGIC) (by simp [liquidate])
  simp only [isDex, isPfl, isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hpf hmk
  refine ledger_of hd.symm P lq_idx (low_ok (by decide)).1 (low_ok (by decide)).2 L fun i hi hp => ?_
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
  rcases hi with rfl | rfl | rfl
  · exact absurd hp (not_pfl hdx.2.2 (by decide))
  · exact absurd hp (not_pfl hmk.2.2 (by decide))
  · exact hw_pfl hd.symm P hpf.1 (keysOkS ix _ _ lq_idx hk 2 (by simp)) (by decide)

theorem tr_ledger {W : World} {ix : Ix} {db post : Db} (r : run W trade ix db = .ok post) (L : LegLedger ix.prog db) :
    LegLedger ix.prog post := by
  obtain ⟨ok, P, -⟩ := post_of_run r
  generalize hd : applyE ix db trade.effs db = d1 at P
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ trade.checks) => ok (c, e) m
  have nd := g (c := .nodup 7) (e := E_ALIAS) (by simp [trade])
  have S4 : ∀ i ∈ [0, 1, 2, 4], i < 7 := by simp
  have hk : ∀ i ∈ [0, 1, 2, 4], ∀ j ∈ [0, 1, 2, 4], i ≠ j → ix.key i ≠ ix.key j :=
    fun i hi j hj hij => nodup_ne nd (S4 i hi) (S4 j hj) hij
  have hdx := g (c := isDex 0) (e := E_MAGIC) (by simp [trade])
  have hmk := g (c := isMkt 1) (e := E_MAGIC) (by simp [trade])
  have hpa := g (c := isPfl 2) (e := E_MAGIC) (by simp [trade])
  have hpb := g (c := isPfl 4) (e := E_MAGIC) (by simp [trade])
  simp only [isDex, isPfl, isMkt, owned, magic, evalC, Bool.and_eq_true, beq_iff_eq, eval, BitVec.toNat_inj] at hdx hmk hpa hpb
  refine ledger_of hd.symm P tr_idx (low_ok (by decide)).1 (low_ok (by decide)).2 L fun i hi hp => ?_
  simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
  rcases hi with rfl | rfl | rfl | rfl
  · exact absurd hp (not_pfl hdx.2.2 (by decide))
  · exact absurd hp (not_pfl hmk.2.2 (by decide))
  · exact hw_pfl hd.symm P hpa.1 (keysOkS ix _ _ tr_idx hk 2 (by simp)) (by decide)
  · exact hw_pfl hd.symm P hpb.1 (keysOkS ix _ _ tr_idx hk 4 (by simp)) (by decide)

theorem coreAll_run {W : World} {ix : Ix} {db post : Db} (r : coreAll W ix db = .ok post) :
    (opOf ix = 10 ∧ run W refresh ix db = .ok post) ∨ (opOf ix ≠ 10 ∧ core W ix db = .ok post) := by
  unfold coreAll at r; split at r
  · cases r
  · split at r
    · exact .inl ⟨by assumption, r⟩
    · exact .inr ⟨by assumption, r⟩

theorem ledger_core {W : World} {ix : Ix} {db post : Db} (r : core W ix db = .ok post) (L : LegLedger ix.prog db) :
    LegLedger ix.prog post := by
  rcases core_run r with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
  · exact dep_ledger h L
  · exact orc_ledger h L
  · exact w7_ledger h L
  · exact lq_ledger h L
  · exact tr_ledger h L

/-- THE HEADER LEDGER ON EVERY TRACE OF THE WHOLE SLICE -/
theorem ledger_all (W : World) (p : Key) : LedgerTraceAll W p := by
  intro db post L R
  induction R with
  | refl => exact L
  | own ix _ hp hr ih =>
    subst hp
    rcases coreAll_run hr with ⟨-, h⟩ | ⟨-, h⟩
    · exact rf_step h ih
    · exact ledger_core h ih
  | other q ix _ hq hr ih => exact ledger_rule ((W q).2 _ _ _ hr) hq ih

/-- (b) FAITHFUL op 7 WITH THE LEDGER DISCHARGED -/
theorem withdraw_trace (W : World) (p : Key) : WithdrawSafeTrace W p := by
  intro db0 db post ix L0 R hp r h7
  have L := ledger_all W p db0 db L0 R
  rcases coreAll_run r with ⟨o, -⟩ | ⟨-, rc⟩
  · omega
  · rcases core_run rc with ⟨o, -⟩ | ⟨o, -⟩ | ⟨-, h⟩ | ⟨o, -⟩ | ⟨o, -⟩ <;> try omega
    obtain ⟨ok, -, -⟩ := post_of_run h
    have ho1 := ok (owned 1, E_OWNER) (by simp [withdraw7])
    have hl1 := ok (.eq (V.dlen 1) (V.lit 976), E_ACCDATA) (by simp [withdraw7])
    have hm1 := ok (magic 1 PFL, E_MAGIC) (by simp [withdraw7])
    simp only [owned, magic, evalC, eval, beq_iff_eq, BitVec.toNat_inj] at ho1 hl1 hm1
    exact w7_safe h (header_of (L _ ⟨hp ▸ ho1, hl1, hm1⟩).2.1)

end Proofs
