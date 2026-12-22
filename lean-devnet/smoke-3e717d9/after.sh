#!/bin/bash
# after.sh: what is left of the controls of the first two runs
. $(dirname $0)/env.sh; cd $D; until grep -q DONE2 ctl2.txt; do sleep 2; done
./build.sh o
export H_CAP=6 H_CAPERR=4 H_RAND=300 H_FEEDS=2 H_MATRIX=1
for x in "governance_module.so $GO" "oracle_amm_matcher.so $AO"; do set -- $x; H_EXPECT=0 ./run.sh $1 c $2 $2 o; echo "$1 old against old, plain comparison | $(python3 -I sum.py diff-c.jsonl | head -1)"; done
# is the wide division around the missed jumps executed at all? an exit there would show in every case that gets there
for i in 610 640 649 659 677; do python3 -I patch.py $AN mut/t.so $i op 0x95 $i reg 0 $i off 0 $i imm 0; H_EXPECT=1 ./run.sh oracle_amm_matcher.so c $AO $D/mut/t.so o; echo "exit placed at instruction $i | $(python3 -I sum.py diff-c.jsonl | head -1)"; done
rm -f diff-c.jsonl mut/*.so; echo DONE3; ./reward.sh > reward.txt 2>&1
