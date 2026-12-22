#!/bin/bash
# incctl1.sh: Op 1 with random schedules, rates and ramps, and the one jump that inc.sh missed
. $(dirname $0)/env.sh; cd $D; A=$F/frozen-3e717d9/incentives_module.so N=$F/frozen-923aafc/incentives_module.so; export H_EXPECT=0 H_CAP=4 H_CAPERR=2 H_RAND=200 H_INC=20000; h() { python3 -I sum.py diff-ic.jsonl | head -1 | grep -o 'cases.*different [0-9]*'; }
./run.sh incentives_module.so ic $A $N n; echo "old against new | $(h)"; python3 -I sum.py diff-ic.jsonl > sum-inc1.txt
m=$(python3 -I mut.py $N mut/i.so 37); H_INC=4000 ./run.sh incentives_module.so ic $A $D/mut/i.so n; echo "seed 37 $m | $(h)"; rm -f mut/i.so
