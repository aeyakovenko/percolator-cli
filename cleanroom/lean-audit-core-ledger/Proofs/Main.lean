import Proofs.Wd
import Proofs.Lq
import Proofs.Misc
import Proofs.Tr
import Proofs.Buffer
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
  · exact (dep_prom h).2.2 B
  · exact (orc_prom h).2.2 B
  · exact (wd_prom h).2.2.2 B
  · exact (lq_prom h).2.2.2 B
  · exact (tr_prom h).2.2.2.2 B

theorem core_promises (W : World) (p : Key) : CorePromises W p := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro db post B R
    induction R with
    | refl => exact B
    | own ix _ hp hr ih => rw [← hp]; exact books_core hr (hp ▸ ih)
    | other q ix _ hq hr ih => exact books_other hq ((W q).2 _ _ _ hr) ih
  · intro ix db post hr h4; obtain ⟨-, r⟩ := hr
    rcases core_run r with ⟨-, h⟩ | ⟨o, -⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩
    · exact (dep_prom h).1
    · exact absurd o h4
    · exact (wd_prom h).2.1
    · exact (lq_prom h).2.1
    · exact (tr_prom h).2.2.1
  · intro ix db post hr h7; obtain ⟨-, r⟩ := hr
    rcases core_run r with ⟨o, -⟩ | ⟨o, -⟩ | ⟨-, h⟩ | ⟨o, -⟩ | ⟨o, -⟩ <;> first | omega | exact (wd_prom h).1
  · intro ix db post hr h12; obtain ⟨-, r⟩ := hr
    rcases core_run r with ⟨o, -⟩ | ⟨o, -⟩ | ⟨o, -⟩ | ⟨-, h⟩ | ⟨o, -⟩
    · omega
    · omega
    · omega
    · have := (lq_prom h).1; exact ⟨this.1, this.2.2.1, this.2.2.2⟩
    · omega
  · intro ix db post hr k hk hne; obtain ⟨hp, r⟩ := hr
    rcases core_run r with ⟨-, h⟩ | ⟨-, h⟩ | ⟨-, h⟩ | ⟨o, h⟩ | ⟨o, h⟩
    · exact .inl ((dep_prom h).2.1 k (hp ▸ hk) hne)
    · exact absurd ((orc_prom h).2.1 k (hp ▸ hk)) hne
    · exact .inl ((wd_prom h).2.2.1 k (hp ▸ hk) hne)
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
