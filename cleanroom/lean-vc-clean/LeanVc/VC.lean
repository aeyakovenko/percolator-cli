import LeanVc.Ledger
/-! The generic VC for a declared ledger step: frames, owners, sizes and the pool magic come from the declaration's
write list (decided), leaving the receipt's pool pointer and one linear VC over the written values. -/

namespace LeanVc

@[simp] theorem upd_owner (db : Db) (k : Key) (o v : Nat) (k' : Key) : (upd db k o v k').owner = (db k').owner := by
  unfold upd; split <;> simp_all
@[simp] theorem upd_size (db : Db) (k : Key) (o v : Nat) (k' : Key) : (upd db k o v k').data.size = (db k').data.size := by
  unfold upd; split <;> simp_all
@[simp] theorem applyW_owner (e : Env) : ∀ ws db k, (applyW e ws db k).owner = (db k).owner
  | [], _, _ => rfl
  | (_, _, _) :: ws, db, k => by simp [applyW, applyW_owner e ws]
@[simp] theorem applyW_size (e : Env) : ∀ ws db k, (applyW e ws db k).data.size = (db k).data.size
  | [], _, _ => rfl
  | (_, _, _) :: ws, db, k => by simp [applyW, applyW_size e ws]

theorem applyW_frame (e : Env) : ∀ ws db k, (∀ w ∈ ws, e.key w.1 ≠ k) → applyW e ws db k = db k
  | [], _, _, _ => rfl
  | (i, o, v) :: ws, db, k, h => by
    simp only [applyW]; rw [applyW_frame e ws _ k (fun w hw => h w (by simp [hw]))]
    have := h (i, o, v) (by simp); simp [upd]; intro h'; exact absurd h'.symm this

/-- the last declared write to field (i, o), if any -/
def lastW (i o : Nat) : List (Nat × Nat × V) → Option V
  | [] => none
  | (i', o', v) :: ws => match lastW i o ws with
    | some x => some x
    | none => if i' = i ∧ o' = o then some v else none

/-- THE READ-OFF: field (i, o) after the writes = the last declared write's value, else the pre-state field -/
def rdPost (e : Env) (ws : List (Nat × Nat × V)) (i o : Nat) : Nat :=
  match lastW i o ws with
  | some v => eval e v
  | none => rd64 (e.acct i).data o

theorem rd_applyW (e : Env) (i o : Nat) (ho : o % 8 = 0) : ∀ ws db,
    (∀ w ∈ ws, w.1 ≠ i → e.key w.1 ≠ e.key i) → (∀ w ∈ ws, w.2.1 % 8 = 0) →
    (∀ w ∈ ws, w.1 = i → w.2.1 + 8 ≤ (db (e.key i)).data.size) →
    rd64 (applyW e ws db (e.key i)).data o = match lastW i o ws with
      | some v => eval e v | none => rd64 (db (e.key i)).data o
  | [], _, _, _, _ => rfl
  | (i', o', v) :: ws, db, hk, ha, hs => by
    have ih := rd_applyW e i o ho ws (upd db (e.key i') o' (eval e v)) (fun w hw => hk w (by simp [hw]))
      (fun w hw => ha w (by simp [hw])) (fun w hw hi => by simpa using hs w (by simp [hw]) hi)
    simp only [applyW, lastW]; rw [ih]
    have hk' := hk _ (List.mem_cons_self); have ha' := ha _ (List.mem_cons_self)
    have hs' := hs _ (List.mem_cons_self)
    simp only at hk' ha' hs'
    split
    · rfl
    · by_cases hi : i' = i
      · subst hi; simp only [upd, ite_true]
        by_cases hoo : o' = o
        · subst hoo; simp [rd64_wr64_same _ _ _ (hs' rfl), Nat.mod_eq_of_lt (eval_lt e v)]
        · simp only [hoo, and_false, ite_false]; exact rd64_wr64_disj _ _ _ _ (by omega)
      · simp [upd, Ne.symm (hk' hi), hi]

/-- the pool's magic is untouched when every write is to the receipt or to the pool at offset >= 8 -/
theorem applyW_rd_pool (e : Env) (ir ip : Nat) (hd : e.key ir ≠ e.key ip) : ∀ ws db,
    (∀ w ∈ ws, w.1 = ir ∨ w.1 = ip) → (∀ w ∈ ws, w.1 = ip → 8 ≤ w.2.1) →
    rd64 (applyW e ws db (e.key ip)).data 0 = rd64 (db (e.key ip)).data 0
  | [], _, _, _ => rfl
  | (i, o, v) :: ws, db, h1, h2 => by
    simp only [applyW]
    rw [applyW_rd_pool e ir ip hd ws _ (fun w hw => h1 w (by simp [hw])) (fun w hw => h2 w (by simp [hw]))]
    simp only [upd]; split
    · next hk => rcases h1 _ List.mem_cons_self with x | x <;> simp only at x <;> subst x
                 · exact absurd hk.symm hd
                 · exact hk ▸ rd64_wr64_disj _ _ _ _ (Or.inr (h2 _ List.mem_cons_self rfl))
    · rfl

/-- THE DECLARED LEDGER STEP: receipt index `ir`, pool index `ip`; the VC is over the declared written values. -/
theorem ledger_decl (prog : Key) (h : H) (e : Env) (ir ip : Nat)
    (hw : ∀ w ∈ h.writes, w.1 = ir ∨ w.1 = ip) (hm : ∀ w ∈ h.writes, w.2.1 % 8 = 0 ∧ w.2.1 + 8 ≤ 136 ∧ (w.1 = ip → 8 ≤ w.2.1))
    (hd : e.key ir ≠ e.key ip) (hown : (e.acct ir).owner = prog)
    (hlr : (e.acct ir).data.size = 136) (hlp : 168 ≤ (e.acct ip).data.size)
    (hr : rdPost e h.writes ir 0 = RECPT → rdPost e h.writes ir 16 = (e.key ip).toNat)
    (vc : rdPost e h.writes ir 8 + rd64 (e.acct ip).data 16
      ≤ (if rd64 (e.acct ir).data 0 = RECPT ∧ rd64 (e.acct ir).data 16 = (e.key ip).toNat then rd64 (e.acct ir).data 8 else 0)
        + rdPost e h.writes ip 16) :
    Ledger prog e.db → Ledger prog (applyW e h.writes e.db) := by
  have rd : ∀ i o, (i = ir ∨ i = ip) → o % 8 = 0 → rd64 (applyW e h.writes e.db (e.key i)).data o = rdPost e h.writes i o :=
    fun i o hi ho => rd_applyW e i o ho _ _
      (fun w hw' hne => by rcases hw w hw' with x | x <;> rcases hi with y | y <;> subst x y <;> simp_all [Ne.symm hd])
      (fun w hw' => (hm w hw').1)
      (fun w hw' _ => by have := (hm w hw').2.1; simp only [Env.acct] at hlr hlp; rcases hi with y | y <;> subst y <;> omega)
  refine ledger_two prog e.db _ (e.key ir) (e.key ip)
    (fun k a b => applyW_frame e _ _ k fun w hw' => by rcases hw w hw' with x | x <;> rw [x] <;> exact Ne.symm ‹_›)
    (applyW_owner e _ _) (applyW_size e _ _) hlr hlp
    (applyW_rd_pool e ir ip hd _ _ hw fun w hw' => (hm w hw').2.2) ?_ ?_
  · intro q ⟨_, _, h0, h16⟩
    rw [rd ir 0 (.inl rfl) rfl] at h0; rw [rd ir 16 (.inl rfl) rfl, hr h0] at h16
    exact (UInt64.toNat_inj.1 h16).symm
  · simp only [Env.acct] at hown hlr vc
    simp only [sh, tot, rd ir 8 (.inl rfl) rfl, rd ip 16 (.inr rfl) rfl, isRec, hown, hlr, true_and]
    exact vc

/-! THE FIX: once its guard is among the (decoded) passed checks, a wrapping sub is exact. `vc_disch` discharges the
guard (b <= a) from the context by omega and the minuend's u64 bound by rd64_lt'. A guarded wrapping add needs no lemma:
omega reads `(a + b) % 2^64` natively once `a + b < 2^64` is in context. -/
theorem wsub_exact {a b : Nat} (h : b ≤ a) (ha : a < 18446744073709551616) :
    (a + (18446744073709551616 - b)) % 18446744073709551616 = a - b := by
  rw [show a + (18446744073709551616 - b) = (a - b) + 18446744073709551616 by omega, Nat.add_mod_right,
    Nat.mod_eq_of_lt (by omega)]
theorem rd64_lt' (d : ByteArray) (o : Nat) : rd64 d o < 18446744073709551616 := rd64_lt d o
macro "vc_disch" : tactic => `(tactic| first | exact rd64_lt' _ _ | exact UInt64.toNat_lt _ | omega)

/-- a handler keeps the ledger: every successful run of it by the program keeps it -/
def Keeps (h : H) : Prop :=
  ∀ prog (e : Env) db', e.ix.prog = prog → run h e = .ok db' → Ledger prog e.db → Ledger prog db'

/-- the per-handler obligation, over the pre-state and the declared written values -/
def LedgerVC (h : H) (e : Env) (ir ip : Nat) : Prop :=
  e.key ip ≠ e.key ir ∧ (e.acct ir).owner = e.ix.prog ∧ (e.acct ir).data.size = 136 ∧ 168 ≤ (e.acct ip).data.size ∧
  (rdPost e h.writes ir 0 = RECPT → rdPost e h.writes ir 16 = (e.key ip).toNat) ∧
  rdPost e h.writes ir 8 + rd64 (e.acct ip).data 16
    ≤ (if rd64 (e.acct ir).data 0 = RECPT ∧ rd64 (e.acct ir).data 16 = (e.key ip).toNat then rd64 (e.acct ir).data 8 else 0)
      + rdPost e h.writes ip 16

/-- THE GENERIC VC THEOREM: Inv ∧ checks pass → Inv after the writes, given the declaration's shape (decided) and the VC. -/
theorem keeps_of_decl (h : H) (ir ip : Nat)
    (hw : ∀ w ∈ h.writes, w.1 = ir ∨ w.1 = ip) (hm : ∀ w ∈ h.writes, w.2.1 % 8 = 0 ∧ w.2.1 + 8 ≤ 136 ∧ (w.1 = ip → 8 ≤ w.2.1))
    (vc : ∀ e, Ok e h.checks → LedgerVC h e ir ip) : Keeps h := by
  intro prog e db' hp hr; obtain ⟨ok, rfl⟩ := run_ok hr
  obtain ⟨a, b, c, d, f, g⟩ := vc e ok; subst hp
  exact ledger_decl _ h e ir ip hw hm (Ne.symm a) b c d f g

/- THE VC TACTIC (generic): decode the passed checks and read the written values off the declaration (pass 1:
composites, while leaves are still named), unfold leaves and branch conditions (pass 2), apply the exactness rule for
subs (pass 3), close with omega. Branch cases (`cases h : evalC e c`) come first when the handler has any. -/
set_option hygiene false in
macro "ledger_vc" : tactic => `(tactic| (
  simp [Ok, LedgerVC, rdPost, lastW, evalC, eval, vc_unfold, *] at ok ⊢ <;>
  simp [vc_leaf, vc_branch, evalC, eval, POOL, RECPT, W] at * <;>
  (try simp (disch := vc_disch) [ok, wsub_exact]) <;> (try split) <;> omega))

end LeanVc
