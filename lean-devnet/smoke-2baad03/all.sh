#!/bin/bash
# all.sh: the six differentials, old frozen-0406e88 against the new files
F=/home/ubuntu/build-tree; export H_CAP=60 H_CAPERR=25 H_RAND=5000
cd /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b
for p in ${PROGS:-oracle_adapter percolator_vault oracle_amm_matcher matcher insurance_module limit_matcher}; do
  n=$F/frozen-f65956b/$p.so; [ $p = oracle_amm_matcher ] && n=$F/frozen-b998084/$p.so
  [ $p = insurance_module ] && n=$F/frozen-531bc4d/$p.so
  [ $p = limit_matcher ] && n=$F/frozen-2baad03/$p.so
  ./run.sh $p.so $p $F/frozen-0406e88/$p.so $n /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/t; echo "$p $(date +%T)"
done
