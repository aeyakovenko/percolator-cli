#!/usr/bin/env bash
# ELF-only pass for percolator-lean fe3ad04 ("fix(incentives): per-target EpochPool + global weightReserve cap (#94)").
# percolator-lean/ = a copy of the 8b17ebc ELF-only tree (its .lake cache) with the sources (and repo metadata) replaced
# by a fresh GitHub clone at fe3ad04 (fresh-clone/, tree ad142f2bf89fa623665181e85b3907b1a6d78763). Same lake targets and
# lean-svm build lines as ../2728492/elf-only.sh. No proofs, no tests.
export PATH=$HOME/.elan/bin:$HOME/.cargo/bin:$PATH
D=/home/ubuntu/build-tree/fe3ad04
cd "$D"
{
cd percolator-lean
diff -rq --exclude .lake --exclude build --exclude '.g*t' ../fresh-clone . && echo "sources == fresh-clone"
grep '"rev"' lake-manifest.json
lake build Percolator.Core.Dispatch Percolator.OracleAdapter Percolator.RewardModule Percolator.InsuranceModule Percolator.OracleAmmMatcher Percolator.PercolatorVault Percolator.GovernanceModule Percolator.IncentivesModule
lake build lean-svm:lean-svm
L=.lake/packages/lean-svm; rm -rf build; mkdir -p build
for pair in "Percolator.Core.Dispatch Percolator.Core.entrypoint percolator" "Percolator.OracleAdapter Percolator.OracleAdapter.entrypoint oracle_adapter" "Percolator.RewardModule Percolator.RewardModule.entrypoint reward_module" "Percolator.InsuranceModule Percolator.InsuranceModule.entrypoint insurance_module" "Percolator.OracleAmmMatcher Percolator.OracleAmmMatcher.entrypoint oracle_amm_matcher" "Percolator.PercolatorVault Percolator.PercolatorVault.entrypoint percolator_vault" "Percolator.GovernanceModule Percolator.GovernanceModule.entrypoint governance_module" "Percolator.IncentivesModule Percolator.IncentivesModule.entrypoint incentives_module"; do
  set -- $pair
  LEAN_PATH="$L/.lake/build/lib/lean:.lake/build/lib/lean" $L/.lake/build/bin/lean-svm build $1 $2 -o build/$3.so --certify
done
sha256sum build/*.so
ls -l build/*.so
echo ELF-EXIT=$?
} > "$D/elf-only.log" 2>&1
