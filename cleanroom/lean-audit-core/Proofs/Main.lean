import Proofs.Wd
import Proofs.Lq
import Proofs.Misc
import Proofs.Tr
import Proofs.Buffer
import Proofs.W7
/-! The promises, over the dispatch and over every trace. -/
namespace Proofs
open Svm Impl Audit

/-- another program keeps Core's accounts and hands it only zeroed new ones: the books stay -/
theorem books_other {p q : Key} {db post : Db} (hq : q ≠ p) (h : OwnRule q db post) (B : Books p db) : Books p post := by
  intro d hD
  by_cases o : (db d).owner = p
  · obtain ⟨-, hdat⟩ := h.keep hq o
    have := B d ⟨o, hdat ▸ hD.2.1, hdat ▸ hD.2.2⟩
    simpa only [u64At, hdat] using this
  · have := hD.2.2; rw [rd_zero (h.newly hD.1 o)] at this; simp [DEX] at this

theorem books_core {W : World} {ix : Ix} {db post : Db} (r : core W ix db = .ok post) (B : Books ix.prog db) :
    Books ix.prog post := by
  rcases core_run r with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
  · exact (dep_prom h).2.2.1 B
  · exact (orc_prom h).2.2.1 B
  · exact (w7_prom h).2.2.1 B
  · exact (lq_prom h).2.2.2.1 B
  · exact (tr_prom h).2.2.2.2.1 B

theorem cap_other {p q : Key} {db post : Db} (hq : q ≠ p) (h : OwnRule q db post) (L : CapLedger p db) : CapLedger p post := by
  intro d hD fs nfs hfs
  have keep : ∀ k, (post k).owner = p → rd (post k).data 0 4 ≠ 0 → (post k).data = (db k).data ∧ (db k).owner = p := by
    intro k ho hm
    by_cases o : (db k).owner = p
    · exact ⟨(h.keep hq o).2, o⟩
    · exact absurd (rd_zero (h.newly ho o) 4 0) hm
  have kd := keep d hD.1 (by rw [hD.2.2]; simp [DEX])
  have pre : ∀ f ∈ fs, (post f).data = (db f).data ∧ isPflA p (db f) ∧ keyAt (db f) 24 = d := fun f hf => by
    have hP := (hfs f hf).1
    have kf := keep f hP.1 (by rw [hP.2.2]; simp [PFL])
    refine ⟨kf.1, ⟨kf.2, kf.1 ▸ hP.2.1, kf.1 ▸ hP.2.2⟩, ?_⟩
    have := (hfs f hf).2; simp only [keyAt, kf.1] at this ⊢; exact this
  have Lp := L d ⟨kd.2, kd.1 ▸ hD.2.1, kd.1 ▸ hD.2.2⟩ fs nfs fun f hf => ⟨(pre f hf).2.1, (pre f hf).2.2⟩
  have : (fs.map fun f => capOf (post f)) = (fs.map fun f => capOf (db f)) :=
    List.map_congr_left fun f hf => by simp only [capOf, u64At, (pre f hf).1]
  rw [this]; simp only [u64At, kd.1]; exact Lp

theorem cap_core {W : World} {ix : Ix} {db post : Db} (r : core W ix db = .ok post) (L : CapLedger ix.prog db) :
    CapLedger ix.prog post := by
  rcases core_run r with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
  · exact (dep_prom h).2.2.2.1 L
  · exact (orc_prom h).2.2.2.1 L
  · exact (w7_prom h).2.2.2.1 L
  · exact (lq_prom h).2.2.2.2.1 L
  · exact (tr_prom h).2.2.2.2.2.1 L

theorem core_promises (W : World) (p : Key) : CorePromises W p := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro db post B R
    induction R with
    | refl => exact B
    | own ix _ hp hr ih => rw [← hp]; exact books_core hr (hp ▸ ih)
    | other q ix _ hq hr ih => exact books_other hq ((W q).2 _ _ _ hr) ih
  · intro db post L R
    induction R with
    | refl => exact L
    | own ix _ hp hr ih => rw [← hp]; exact cap_core hr (hp ▸ ih)
    | other q ix _ hq hr ih => exact cap_other hq ((W q).2 _ _ _ hr) ih
  · intro ix db post hr h4; obtain ⟨-, r⟩ := hr
    rcases core_run r with ⟨-, h⟩ | ⟨o, -⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
    · exact (dep_prom h).1
    · exact absurd o h4
    · exact (w7_prom h).1
    · exact (lq_prom h).2.1
    · exact (tr_prom h).2.2.1
  · intro ix db post hr h7 HL; obtain ⟨-, r⟩ := hr
    rcases core_run r with ⟨o, -⟩ | ⟨o, -⟩ | ⟨-, h⟩ | ⟨o, -⟩ | ⟨o, -⟩ <;> first | omega | exact w7_safe h HL
  · intro ix db post hr h12; obtain ⟨-, r⟩ := hr
    rcases core_run r with ⟨o, -⟩ | ⟨o, -⟩ | ⟨o, -⟩ | ⟨-, h⟩ | ⟨o, -⟩
    · omega
    · omega
    · omega
    · have := (lq_prom h).1; exact ⟨this.1, this.2.2.1, this.2.2.2⟩
    · omega
  · intro ix db post fs hr h12 nfs h2 hfs; obtain ⟨hp, r⟩ := hr
    rcases core_run r with ⟨o, -⟩ | ⟨o, -⟩ | ⟨o, -⟩ | ⟨-, h⟩ | ⟨o, -⟩
    · omega
    · omega
    · omega
    · exact lq_slack h fs nfs h2 (hp ▸ hfs)
    · omega
  · intro ix db post hr k hk hne; obtain ⟨hp, r⟩ := hr
    rcases core_run r with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨o, h⟩ | ⟨o, h⟩
    · exact .inl ((dep_prom h).2.1 k (hp ▸ hk) hne)
    · exact absurd ((orc_prom h).2.1 k (hp ▸ hk)) hne
    · exact .inl ((w7_prom h).2.1 k (hp ▸ hk) hne)
    · exact .inr (.inr ⟨o, (lq_prom h).2.2.1 k (hp ▸ hk) hne⟩)
    · rcases (tr_prom h).2.2.2.1 k (hp ▸ hk) hne with s | ⟨a, b⟩
      · exact .inl s
      · exact .inr (.inl ⟨o, hp ▸ a, b⟩)
  · intro ix db post hr; obtain ⟨-, r⟩ := hr
    rcases core_run r with ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩ | ⟨o, h⟩
    · refine ⟨fun c => by omega, fun c => by omega, fun c => by omega⟩
    · exact ⟨fun c => by omega, fun c => by omega, fun _ => (orc_prom h).1⟩
    · refine ⟨fun c => by omega, fun c => by omega, fun c => by omega⟩
    · exact ⟨fun _ => ⟨(lq_prom h).1.1, (lq_prom h).1.2.1⟩, fun c => by omega, fun c => by omega⟩
    · exact ⟨fun _ => (tr_prom h).1, fun _ => (tr_prom h).2.1, fun c => by omega⟩

end Proofs
