#!/usr/bin/env bash
# percolator-lean d27e579 (last upstream commit with lean-svm 0a4ed4d and deployed-identical program source; closes #78 #80 #81 #84 #88 #89 #90 #91): copy of the a361ab7 tree (.lake cache) with sources rsynced from a fresh GitHub clone checked out at d27e579.
# Pass 1: the 8 ELFs (same lake targets / lean-svm --certify lines as scripts/build-and-test.sh).
# Pass 2: the FULL proof tree -- every module under Percolator/Verify plus the default target (Percolator).
export PATH=$HOME/.elan/bin:$HOME/.cargo/bin:$PATH
D=/home/ubuntu/build-tree/d27e579
cd "$D/percolator-lean"
{
diff -rq --exclude .lake --exclude build --exclude '.g*t' ../fresh-clone . && echo "sources == fresh-clone"
cat lean-toolchain; lean --version; grep '"rev"' lake-manifest.json
lake build Percolator.Core.Dispatch Percolator.OracleAdapter Percolator.RewardModule Percolator.InsuranceModule Percolator.OracleAmmMatcher Percolator.PercolatorVault Percolator.GovernanceModule Percolator.IncentivesModule
lake build lean-svm:lean-svm
L=.lake/packages/lean-svm; git -C $L rev-parse HEAD; git -C $L status --short | head; rm -rf build; mkdir -p build
for pair in "Percolator.Core.Dispatch Percolator.Core.entrypoint percolator" "Percolator.OracleAdapter Percolator.OracleAdapter.entrypoint oracle_adapter" "Percolator.RewardModule Percolator.RewardModule.entrypoint reward_module" "Percolator.InsuranceModule Percolator.InsuranceModule.entrypoint insurance_module" "Percolator.OracleAmmMatcher Percolator.OracleAmmMatcher.entrypoint oracle_amm_matcher" "Percolator.PercolatorVault Percolator.PercolatorVault.entrypoint percolator_vault" "Percolator.GovernanceModule Percolator.GovernanceModule.entrypoint governance_module" "Percolator.IncentivesModule Percolator.IncentivesModule.entrypoint incentives_module"; do
  set -- $pair
  LEAN_PATH="$L/.lake/build/lib/lean:.lake/build/lib/lean" $L/.lake/build/bin/lean-svm build $1 $2 -o build/$3.so --certify
done
sha256sum build/*.so
ls -l build/*.so
} > "$D/elf.log" 2>&1
{
date -u
MODS=$(ls Percolator/Verify/*.lean | sed 's#/#.#g; s#\.lean$##')
echo "targets: Percolator $MODS"
time lake build Percolator $MODS
echo PROOF-EXIT=$?
date -u
} > "$D/proofs.log" 2>&1
