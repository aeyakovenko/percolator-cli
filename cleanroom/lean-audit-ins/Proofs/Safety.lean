import Proofs.Init
/-! Promises (1)-(5) and (7), assembled over the dispatch. -/
namespace Proofs
open Svm Impl Audit

theorem ins_ok {Wd : World} {ix : Ix} {db post : Db} (h : ins Wd ix db = .ok post) :
    (opOf ix = 0 ∧ run Wd initPool ix db = .ok post) ∨
    (opOf ix = 1 ∧ run Wd deposit ix db = .ok post) ∨ (opOf ix = 2 ∧ run Wd withdraw ix db = .ok post) ∨
    (opOf ix = 3 ∧ run Wd close ix db = .ok post) ∨ (opOf ix = 4 ∧ run Wd request ix db = .ok post) ∨
    (opOf ix = 5 ∧ run Wd cancel ix db = .ok post) := by
  unfold ins at h; split at h
  · cases h
  · unfold opOf; split at h <;> simp_all

theorem inv_rule {p q : Key} {d d' : Db} (h : OwnRule q d d') (hq : q ≠ p) : Inv p d → Inv p d' :=
  inv_post ⟨fun k hk => ⟨(h.keep hq hk).1, (h.keep hq hk).2.1⟩, fun k hk => (h.keep hq hk).2.2, fun k a b => h.newly a b,
    ledger_rule h hq⟩

theorem share_sum (Wd : World) (p : Key) : ShareSum Wd p := by
  intro db post L R
  induction R with
  | refl => exact L
  | @own _ _ ix _ hp hr ih =>
    subst hp
    rcases ins_ok hr with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
    · exact ((in_prom h).2.2 ih).1
    · exact (dep_prom h).2.2.2.2.2.2 ih
    · exact (wd_prom h).2.2.2.2.2.2.2 ih
    · exact (cl_prom h).2.2.2.2.2.2.2 ih
    · exact (queue_prom h rfl rfl 1 rq_q).2.2.2.2.2.2 ih
    · exact (queue_prom h rfl rfl 0 cn_q).2.2.2.2.2.2 ih
  | @other _ _ q ix _ hq hr ih => exact inv_rule ((Wd q).2 _ _ _ hr) hq ih
  | @reap mid _ ih =>
    obtain ⟨Ld, hl, hrf⟩ := ih
    have alive : ∀ k, (mid k).lamports ≠ 0 → (if (mid k).lamports = 0 then (⟨0, 0, ByteArray.empty⟩ : Acct) else mid k) = mid k :=
      fun k h => if_neg h
    have dead : ∀ k, (mid k).lamports = 0 → (if (mid k).lamports = 0 then (⟨0, 0, ByteArray.empty⟩ : Acct) else mid k).data.size = 0 :=
      fun k h => by rw [if_pos h]; rfl
    have pl : ∀ q, isPool p (if (mid q).lamports = 0 then (⟨0, 0, ByteArray.empty⟩ : Acct) else mid q) → (mid q).lamports ≠ 0 :=
      fun q hq h => by have := hq.2.1; rw [dead q h] at this; omega
    have rl : ∀ k q, isRec p q (if (mid k).lamports = 0 then (⟨0, 0, ByteArray.empty⟩ : Acct) else mid k) → (mid k).lamports ≠ 0 :=
      fun k q hk h => by have := hk.2.1; rw [dead k h] at this; omega
    refine ⟨ledger_mono (fun k q hq => ?_) (fun q hq => ?_) Ld, fun q hq => ?_, fun k q hk => ?_⟩
    · have a := alive k (rl k q hq); rw [a] at hq ⊢; exact ⟨hq, Nat.le_refl _⟩
    · have a := alive q (pl q hq); rw [a] at hq ⊢; exact ⟨hq, Nat.le_refl _⟩
    · dsimp only at hq ⊢; have a := alive q (pl q hq); rw [a] at hq ⊢; exact hl q hq
    · dsimp only at hk ⊢; have a := alive k (rl k q hk); rw [a] at hk
      have hp := hrf k q hk; rw [alive q (Nat.pos_iff_ne_zero.1 (hl q hp))]; exact hp

theorem genesis (Wd : World) (p : Key) : Genesis Wd p := fun db post h R =>
  (share_sum Wd p db post ⟨fun q hq => absurd hq.1 (h q), fun q hq => absurd hq.1 (h q), fun r q hr => absurd hr.1 (h r)⟩ R).1

theorem init_pool (Wd : World) (p : Key) : InitPool Wd p := by
  intro ix db post I ⟨hp, h⟩ o; subst hp
  rcases ins_ok h with ⟨-, h⟩ | ⟨o', _⟩ | ⟨o', _⟩ | ⟨o', _⟩ | ⟨o', _⟩ | ⟨o', _⟩
  · exact ((in_prom h).2.2 I).2
  all_goals omega

/-- InitPool: account 0 was no module account (no pool, no live receipt); everything else keeps its bytes -/
theorem in_view {Wd ix db post} (h : run Wd initPool ix db = .ok post) :
    (∀ k, k ≠ ix.key 0 → (post k).data = (db k).data ∧ (post k).owner = (db k).owner) ∧
    ¬ live ix.prog (db (ix.key 0)) ∧ ∀ q, isPool ix.prog (db q) → q ≠ ix.key 0 := by
  obtain ⟨F, h0, -⟩ := in_prom h
  exact ⟨F, fun hl => by have := (live_iff.1 hl).2.1; omega, fun q hq e => by subst e; have := hq.2.1; omega⟩

theorem conservation (Wd : World) (p : Key) : Conservation Wd p := by
  intro ix db post ⟨hp, h⟩; subst hp
  rcases ins_ok h with ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩
  · obtain ⟨F, nl, np⟩ := in_view h
    refine ⟨fun k _ h0 _ => (F k h0).1, fun e => by omega, fun e => by omega, fun _ k hl => ?_, fun _ _ k hk => ?_⟩
    · have h0 : k ≠ ix.key 0 := fun e => by subst e; exact nl hl
      simp only [sh, (F k h0).1]; exact Nat.le_refl _
    · simp only [tot, (F k (np k hk)).1]
  · have D := dep_prom h; exact ⟨D.2.1, fun e => by omega, fun _ => D.2.2.1, fun e => absurd o e, fun e => absurd o e⟩
  · have D := wd_prom h; exact ⟨D.2.1, fun _ => D.2.2.1, fun e => by omega, fun _ => D.2.2.2.2.2.2.1, fun _ e => absurd o e⟩
  · have D := cl_prom h; exact ⟨D.2.1, fun e => by omega, fun e => by omega, fun _ => D.2.2.2.2.2.1, fun _ _ => D.2.2.2.2.2.2.1⟩
  · have Q := queue_prom h rfl rfl 1 rq_q
    exact ⟨fun k _ _ h1 => by rw [Q.2.2.1 k h1], fun e => by omega, fun e => by omega,
      fun _ k _ => Nat.le_of_eq (Q.2.2.2.1 k), fun _ _ k _ => Q.2.2.2.2.2.1 k⟩
  · have Q := queue_prom h rfl rfl 0 cn_q
    exact ⟨fun k _ h0 _ => by rw [Q.2.2.1 k h0], fun e => by omega, fun e => by omega,
      fun _ k _ => Nat.le_of_eq (Q.2.2.2.1 k), fun _ _ k _ => Q.2.2.2.2.2.1 k⟩

/-- InitPool changes no live receipt -/
theorem in_live {Wd ix db post} (h : run Wd initPool ix db = .ok post) {k : Key} (hl : live ix.prog (db k)) :
    (post k).data = (db k).data ∧ (post k).owner = (db k).owner := by
  obtain ⟨F, nl, -⟩ := in_view h
  exact F k fun e => by subst e; exact nl hl

theorem owner_only (Wd : World) (p : Key) : OwnerOnly Wd p := by
  intro ix db post ⟨hp, h⟩; subst hp
  rcases ins_ok h with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
  · exact fun k hl hne => absurd (in_live h hl).1 hne
  · exact (dep_prom h).2.2.2.1
  · exact (wd_prom h).2.2.2.1
  · exact (cl_prom h).2.2.1
  · have Q := queue_prom h rfl rfl 1 rq_q; have R := rq_owner Q.1
    intro k _ hne; by_cases h1 : k = ix.key 1
    · subst h1; rw [R.1]; exact R.2
    · exact absurd (by rw [Q.2.2.1 k h1]) hne
  · have Q := queue_prom h rfl rfl 0 cn_q; have R := cn_owner Q.1
    intro k _ hne; by_cases h0 : k = ix.key 0
    · subst h0; rw [R.1]; exact R.2
    · exact absurd (by rw [Q.2.2.1 k h0]) hne

theorem no_double_claim (Wd : World) (p : Key) : NoDoubleClaim Wd p := by
  intro ix db post ⟨hp, h⟩; subst hp
  rcases ins_ok h with ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩
  · exact fun k hl hlt => by simp only [sh, (in_live h hl).1] at hlt; omega
  · exact fun k hl hlt => absurd hlt ((dep_prom h).2.2.2.2.1 k hl)
  · exact fun k hl hlt => ⟨o, ((wd_prom h).2.2.2.2.1 k hl hlt).1⟩
  · exact fun k hl hlt => absurd hlt ((cl_prom h).2.2.2.1 k hl)
  · exact fun k _ hlt => by rw [(queue_prom h rfl rfl 1 rq_q).2.2.2.1 k] at hlt; omega
  · exact fun k _ hlt => by rw [(queue_prom h rfl rfl 0 cn_q).2.2.2.1 k] at hlt; omega

theorem close_rent (Wd : World) (p : Key) : CloseRent Wd p := by
  intro ix db post ⟨hp, h⟩; subst hp
  rcases ins_ok h with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
  · intro k hl hn; obtain ⟨e, o⟩ := in_live h hl
    exact absurd (live_iff.2 ⟨o.trans (live_iff.1 hl).1, e ▸ (live_iff.1 hl).2.1, e ▸ (live_iff.1 hl).2.2⟩) hn
  · exact fun k hl hn => absurd ((dep_prom h).2.2.2.2.2.1 k hl) hn
  · exact fun k hl hn => absurd ((wd_prom h).2.2.2.2.2.1 k hl) hn
  · exact (cl_prom h).2.2.2.2.1
  · exact fun k hl hn => absurd ((queue_prom h rfl rfl 1 rq_q).2.2.2.2.1 k hl) hn
  · exact fun k hl hn => absurd ((queue_prom h rfl rfl 0 cn_q).2.2.2.2.1 k hl) hn

theorem delay (Wd : World) (p : Key) : Delay Wd p := by
  intro ix db post ⟨hp, h⟩; subst hp
  rcases ins_ok h with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
  · exact fun k hl hlt => by simp only [sh, (in_live h hl).1] at hlt; omega
  · exact fun k hl hlt => absurd hlt ((dep_prom h).2.2.2.2.1 k hl)
  · exact fun k hl hlt => ((wd_prom h).2.2.2.2.1 k hl hlt).2
  · exact fun k hl hlt => absurd hlt ((cl_prom h).2.2.2.1 k hl)
  · exact fun k _ hlt => by rw [(queue_prom h rfl rfl 1 rq_q).2.2.2.1 k] at hlt; omega
  · exact fun k _ hlt => by rw [(queue_prom h rfl rfl 0 cn_q).2.2.2.1 k] at hlt; omega

end Proofs
