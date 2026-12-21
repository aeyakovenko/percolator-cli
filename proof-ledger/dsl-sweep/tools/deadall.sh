#!/bin/sh
# Dead program code (decls in a program's own source files not reachable from its dispatch).
S=$(dirname "$0")/..
run() {
  prog=$1; pat=$2; shift 2
  python3 -I "$S/scripts/opscan.py" "$S/decls.pkl" "$prog" --dead "$@" | awk -F'\t' -v P="$pat" '$5!="PURE" && $4 ~ P' | sed 's/Percolator\///g'
}
run core 'Core/' Percolator.Core.dispatch
run vault 'PercolatorVault' Percolator.PercolatorVault.dispatch
run ins 'Insurance' Percolator.InsuranceModule.dispatch
run rew 'Reward' Percolator.RewardModule.dispatch
# gov: own dispatch only (the Incentives dispatch is not in the gov pool); a Gov helper used only by Incentives would show here
run gov 'Governance' Percolator.GovernanceModule.dispatch
run inc 'Incentives' Percolator.IncentivesModule.dispatch
run orc 'OracleAdapter|EwmaOracle' Percolator.OracleAdapter.dispatch Percolator.EwmaOracle.dispatch
run mat 'Matcher.lean|LimitMatcher|OracleAmmMatcher' Percolator.Matcher.dispatch Percolator.LimitMatcher.dispatch Percolator.OracleAmmMatcher.dispatch
