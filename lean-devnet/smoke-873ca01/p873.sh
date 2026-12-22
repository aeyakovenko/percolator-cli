#!/bin/bash
# p873.sh: percolator-lean 873ca01 (new lean-svm pin) against the files before it: 4 programs, nothing may differ but CU. w = tests loading the new files, x = tests loading the old ones
. $(dirname $0)/env.sh; cd $D; N=$F/frozen-873ca01; O() { case $1 in percolator) echo $F/frozen-9d41c2f;; limit_matcher) echo $F/frozen-3e717d9;; reward_module) echo $F/frozen-29e5faf;; governance_module) echo $F/frozen-dbdabd2;; esac; }
export H_EXPECT=0 H_CAP=6 H_CAPERR=3 H_RAND=500 H_MATRIX=2 H_ORDER=1 H_FOCUS=7,11,12,23
for p in ${PROGS:-percolator limit_matcher reward_module governance_module}; do for r in w x; do ./run.sh $p.so 873-$p-$r $(O $p)/$p.so $N/$p.so $r; python3 -I sum.py diff-873-$p-$r.jsonl > sum-873-$p-$r.txt; echo "$p, tests loading the $([ $r = w ] && echo new || echo old) files | $(head -1 sum-873-$p-$r.txt | grep -o 'cases.*') | $(grep 'test result' logs/run-873-$p-$r.txt) $(tail -1 logs/run-873-$p-$r.txt)"; done; done
echo DONE
