import Proofs.Bk
import Proofs.LegLedger
import Proofs.SolvTrace
/-! RefreshLeg (op 10) keeps system solvency: settlement only moves amounts between the Dex's capital, insurance and
residual buckets (loser capital repays fronting, the rest goes to the residual; a winner is paid from the pool, the part
beyond it fronted by insurance). The vault and the buffer are never written. -/
namespace Proofs
open Svm Impl Audit Impl.Rf V C

set_option maxRecDepth 20000

attribute [local irreducible] Svm.rd Svm.mulDiv

theorem wh_get {ix : Ix} {db : Db} {g c : C} (h : evalC ix db (wh g c) = true) (hg : evalC ix db g = true) :
    evalC ix db c = true := by
  simp only [wh, evalC, hg] at h; simpa using h

theorem add_lt {ix : Ix} {db : Db} (a b : V) : eval ix db (.add a b) < W64 := Nat.mod_lt _ (by decide)
theorem sub_lt {ix : Ix} {db : Db} (a b : V) : eval ix db (.sub a b) < W64 := Nat.mod_lt _ (by decide)

/-- the payout split, generic: a winner's `p` is paid from the pool (`P`) or, beyond the pool's `m`, fronted (`F`); the
three buckets keep their sum (wrapping u64 arithmetic as `eval` computes it) -/
theorem payout {P F : Bool} {c i r p m q : Nat} (hc : c < W64) (hi : i < W64) (hr : r < W64) (hp : p < W64) (hm : m ≤ p)
    (hq : q = (p + (W64 - m)) % W64) (hPF : F = true → P = false) (hP : P = true → p ≤ r ∧ c + p < W64)
    (hF : F = true → m ≤ r ∧ c + p < W64 ∧ (0 < q → q ≤ i)) :
    (if (P || F) = true then (c + p) % W64 else c) + (if (F && decide (0 < q)) = true then (i + (W64 - q)) % W64 else i) +
      (if (P || F) = true then (r + (W64 - if P = true then p else m)) % W64 else r) = c + i + r ∧
    (if (P || F) = true then (c + p) % W64 else c) < W64 ∧
    (if (F && decide (0 < q)) = true then (i + (W64 - q)) % W64 else i) < W64 ∧
    (if (P || F) = true then (r + (W64 - if P = true then p else m)) % W64 else r) < W64 := by
  subst hq; simp only [W64] at *; cases P <;> cases F <;> simp_all <;> (try split) <;> omega

/-- the settle path's bucket moves sum to zero -/
theorem rf_conserve {ix : Ix} {db : Db} (ok : Ok ix db refresh.checks) (hp : evalC ix db probe = false) :
    eval ix db dtc2 + eval ix db dti2 + eval ix db dtr2 =
      eval ix db (u64 0 D_totalCapital) + eval ix db (u64 0 D_totalInsurance) + eval ix db (u64 0 D_totalResidual) ∧
    eval ix db dtc2 < W64 ∧ eval ix db dti2 < W64 ∧ eval ix db dtr2 < W64 := by
  have g := fun c e (m : (c, e) ∈ refresh.checks) => ok _ m
  have w := fun {gd c : C} (m : (st (wh gd c), E_OVERFLOW) ∈ refresh.checks) => wh_get (st_get (g _ _ m) hp)
  have k1 := w (gd := lp (pos c135)) (c := .le c135 (u64 0 D_totalCapital)) (by simp [refresh])
  have k2 := w (gd := repay) (c := noCarry (u64 0 D_totalInsurance) c137) (by simp [refresh])
  have k3 := w (gd := resid) (c := noCarry (u64 0 D_totalResidual) c138) (by simp [refresh])
  have k4 := w (gd := poolPays) (c := .le pp1 dtr1) (by simp [refresh])
  have k5 := w (gd := poolPays) (c := noCarry dtc1 pp1) (by simp [refresh])
  have k6 := w (gd := .and fronts (pos c146)) (c := .le c146 dtr1) (by simp [refresh])
  have k7 := w (gd := fr) (c := .le c147 dti1) (by simp [refresh])
  have k8 := w (gd := fronts) (c := noCarry dtc1 pp1) (by simp [refresh])
  have hn := (rf_checks ok).1
  -- the inputs
  have hC := ev_u64 ix db 0 D_totalCapital
  have hI := ev_u64 ix db 0 D_totalInsurance
  have hR := ev_u64 ix db 0 D_totalResidual
  have hs : eval ix db c135 < W64 := add_lt _ _
  have ha : eval ix db c137 ≤ eval ix db c135 := ev_mn_le_l _ _
  have hb : eval ix db c138 = eval ix db c135 - eval ix db c137 := ev_sub ha hs
  have hpp : eval ix db pp1 < W64 := by
    have : eval ix db pp < W64 := by
      simp only [pp]; rw [ev_leg rfl hn]; exact rd8 _ _
    simp only [pp1, ev_ite]; split
    · exact add_lt _ _
    · split
      · exact sub_lt _ _
      · exact this
  have hm : eval ix db c146 ≤ eval ix db pp1 := ev_mn_le_l _ _
  -- stage A: the loser's capital
  have eRp : evalC ix db repay = (evalC ix db (lp (pos c135)) && decide (0 < eval ix db c137)) := by
    simp only [repay, lp, pos, Impl.lt, evalC, eval, Bool.and_assoc]; simp [Nat.pos_iff_ne_zero]
  have eRs : evalC ix db resid = (evalC ix db (lp (pos c135)) && decide (0 < eval ix db c138)) := by
    simp only [resid, lp, pos, Impl.lt, evalC, eval, Bool.and_assoc]; simp [Nat.pos_iff_ne_zero]
  have A : eval ix db dtc1 + eval ix db dti1 + eval ix db dtr1 =
      eval ix db (u64 0 D_totalCapital) + eval ix db (u64 0 D_totalInsurance) + eval ix db (u64 0 D_totalResidual) ∧
      eval ix db dtc1 < W64 ∧ eval ix db dti1 < W64 ∧ eval ix db dtr1 < W64 := by
    have l1 := fun L => of_decide_eq_true (k1 L)
    have l2 := fun L => of_decide_eq_true (k2 L)
    have l3 := fun L => of_decide_eq_true (k3 L)
    simp only [dtc1, dti1, dtr1, ev_ite]
    split <;> split <;> split <;> simp_all <;> grind [ev_add, ev_sub]
  obtain ⟨eA, wC, wI, wR⟩ := A
  -- stage B: the winner's payout, by `payout`
  have nPF : evalC ix db fronts = true → evalC ix db poolPays = false := by
    intro h; simp only [fronts, tryFront, evalC, Bool.and_eq_true, Bool.not_eq_true'] at h; exact h.1.2.1
  have eFr : evalC ix db fr = (evalC ix db fronts && decide (0 < eval ix db c147)) := by
    simp only [fr, pos, Impl.lt, evalC, eval]; simp [Nat.pos_iff_ne_zero]
  have l6 : evalC ix db fronts = true → eval ix db c146 ≤ eval ix db dtr1 := fun F => by
    by_cases m0 : 0 < eval ix db c146
    · exact of_decide_eq_true (k6 (by simp only [evalC, F, pos, Impl.lt, eval, Bool.true_and]; simpa using Nat.pos_iff_ne_zero.mp m0))
    · omega
  have := payout (P := evalC ix db poolPays) wC wI wR hpp hm rfl nPF
    (fun P => ⟨of_decide_eq_true (k4 P), of_decide_eq_true (k5 P)⟩)
    (fun F => ⟨l6 F, of_decide_eq_true (k8 F), fun q0 => of_decide_eq_true (k7 (by rw [eFr, F, Bool.true_and]; exact decide_eq_true q0))⟩)
  simp only [dtc2, dti2, dtr2, fromPool, ev_ite, eFr]; exact ⟨this.1.trans eA, this.2⟩

theorem rf_lowE2 : refresh.effs.all lowE2 = true := by decide +kernel

/-- RefreshLeg keeps the system solvent: the vault and the buffer are untouched, the three buckets' sum is kept -/
theorem rf_solv {W : World} {ix : Ix} {db post : Db} (r : run W refresh ix db = .ok post) (B : SystemSolvent ix.prog db) :
    SystemSolvent ix.prog post := by
  obtain ⟨ok, P, hc⟩ := post_of_run r
  have pe := hc rfl
  generalize hd : applyE ix db refresh.effs db = d1 at P pe
  have g := fun {c : C} {e : Nat} (m : (c, e) ∈ refresh.checks) => ok (c, e) m
  obtain ⟨-, nd, hl0, -, -, -⟩ := rf_checks ok
  have hk : ∀ i ∈ [0, 1, 2], ∀ j ∈ [0, 1, 2], i ≠ j → ix.key i ≠ ix.key j := by
    intro i hi j hj hij; simp only [List.mem_cons, List.not_mem_nil, or_false] at hi hj
    exact nodup_ne nd (by omega) (by omega) hij
  have ho0 := g (c := owned 0) (e := E_OWNER) (by simp [refresh])
  have hm1 := g (c := magic 1 MARKET) (e := E_MAGIC) (by simp [refresh])
  have hm2 := g (c := magic 2 PFL) (e := E_MAGIC) (by simp [refresh])
  simp only [owned, magic, evalC, eval, beq_iff_eq, BitVec.toNat_inj] at ho0 hm1 hm2
  have K0 := keysOkS ix _ _ rf_idx hk 0 (by simp)
  have A0 := acct_post hd.symm P ho0
  have s0 : 136 = (db (ix.key 0)).data.size := hl0.symm
  have hit : ∀ (o : Nat) (v : V), o + 8 ≤ 136 → lk 0 o 8 refresh.effs = .hit v →
      u64At (post (ix.key 0)) o = eval ix db v % 256 ^ 8 := fun o v ho hv => by
    simp only [u64At, A0.2]; rw [← hd]; exact rd_hit _ _ 0 o 8 v _ _ K0 hv (by omega)
  have miss : ∀ o, o + 8 ≤ 136 → isMiss (lk 0 o 8 refresh.effs) = true →
      u64At (post (ix.key 0)) o = u64At (db (ix.key 0)) o := fun o _ h => by
    have m : lk 0 o 8 refresh.effs = .miss := by revert h; cases lk 0 o 8 refresh.effs <;> simp [isMiss]
    simp only [u64At, A0.2]; rw [← hd]; exact rd_miss _ _ 0 o 8 _ _ K0 m
  have p96 := hit 96 (.ite probe (u64 0 D_totalCapital) dtc2) (by decide) (by rfl)
  have p104 := hit 104 (.ite probe (u64 0 D_totalInsurance) dti2) (by decide) (by rfl)
  have p112 := hit 112 (.ite probe (u64 0 D_totalResidual) dtr2) (by decide) (by rfl)
  have p88 := miss 88 (by decide) (by decide +kernel)
  have p128 := miss 128 (by decide) (by decide +kernel)
  refine solv_gen2 hd.symm P rf_idx rf_lowE2 B (fun _ => ⟨p88, ?_⟩) fun i hi h0 => ?_
  · have e96 : eval ix db (u64 0 D_totalCapital) = u64At (db (ix.key 0)) 96 := rfl
    have e104 : eval ix db (u64 0 D_totalInsurance) = u64At (db (ix.key 0)) 104 := rfl
    have e112 : eval ix db (u64 0 D_totalResidual) = u64At (db (ix.key 0)) 112 := rfl
    rw [p96, p104, p112, p128]; simp only [ev_ite]
    by_cases hp : evalC ix db probe = true
    · simp only [hp, ↓reduceIte]
      rw [mod8 (ev_u64 _ _ _ _), mod8 (ev_u64 _ _ _ _), mod8 (ev_u64 _ _ _ _), e96, e104, e112]
    · obtain ⟨e, w1, w2, w3⟩ := rf_conserve ok (by simpa using hp)
      simp only [hp, Bool.false_eq_true, ↓reduceIte]
      rw [mod8 w1, mod8 w2, mod8 w3]; omega
  · simp only [List.mem_cons, List.not_mem_nil, or_false] at hi
    rcases hi with rfl | rfl | rfl
    · exact absurd rfl h0
    · exact not_dex hm1 (by decide)
    · exact not_dex hm2 (by decide)

/-- SYSTEM SOLVENCY on every trace of the slice plus the bankrupt settle -/
theorem solv_trace (W : World) (p : Key) : SolvencyTrace W p := solv_trace_of W p fun _ _ _ r B => rf_solv r B

end Proofs
