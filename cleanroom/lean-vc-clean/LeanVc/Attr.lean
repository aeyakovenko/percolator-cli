import Lean
/-! simp sets for the VC tactic: `vc_unfold` = a handler's declaration and its composite named values; `vc_leaf` = its leaf reads; `vc_branch` = its
branch conditions (unfolded only after the branch case split). -/
register_simp_attr vc_unfold
register_simp_attr vc_branch
register_simp_attr vc_leaf
