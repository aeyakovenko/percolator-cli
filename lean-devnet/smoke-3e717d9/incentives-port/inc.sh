#!/bin/bash
# inc.sh: the Incentives DSL port 923aafc7 against 3e717d9: everything must be identical. Then controls (the -i copy of the tests loads the new file)
. $(dirname $0)/env.sh; cd $D; A=$F/frozen-3e717d9/incentives_module.so N=$F/frozen-923aafc/incentives_module.so; export H_EXPECT=0 H_CAP=8 H_CAPERR=4 H_RAND=500 H_INC=${H_INC:-20000}; h() { python3 -I sum.py $1 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*'; }
./run.sh incentives_module.so inc-n $A $N n; echo "tests on the old file | $(h diff-inc-n.jsonl) $(grep 'test result' logs/run-inc-n.txt)"; [ "$1" = quick ] && exit
./run.sh incentives_module.so inc-i $A $N i; echo "tests on the new file | $(h diff-inc-i.jsonl) $(grep 'test result' logs/run-inc-i.txt)"
export H_CAP=4 H_CAPERR=2 H_RAND=200 H_INC=4000; ./run.sh incentives_module.so ic $A $A n; echo "old against old | $(h diff-ic.jsonl)"; ./run.sh incentives_module.so ic $N $N i; echo "new against new | $(h diff-ic.jsonl)"
for s in $(seq 1 40); do m=$(python3 -I mut.py $N mut/i.so $s); timeout 600 ./run.sh incentives_module.so ic $A $D/mut/i.so n; echo "seed $s $m | $(h diff-ic.jsonl) $(tail -1 logs/run-ic.txt)"; done; rm -f diff-ic.jsonl mut/i.so; echo DONE
