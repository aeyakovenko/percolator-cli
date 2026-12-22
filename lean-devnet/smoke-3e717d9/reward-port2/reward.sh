#!/bin/bash
# reward.sh: the Reward DSL port 29e5fafd against 3e717d9: plain comparison, everything must be identical. Then controls.
. $(dirname $0)/env.sh; cd $D; A=$F/frozen-3e717d9/reward_module.so N=$F/frozen-29e5faf/reward_module.so; export H_EXPECT=0 H_CAP=12 H_CAPERR=6 H_RAND=1000
./run.sh reward_module.so rew-n $A $N n; echo RUN DONE
[ "$1" = quick ] && exit
export H_CAP=8 H_CAPERR=4 H_RAND=300; ./run.sh reward_module.so rew-q $A $N q; echo RUN2 DONE
for x in "$A n" "$N q"; do set -- $x; ./run.sh reward_module.so c $1 $1 $2; echo "same file on both sides | $(python3 -I sum.py diff-c.jsonl | head -1)"; done
for s in $(seq 1 40); do m=$(python3 -I mut.py $N mut/w.so $s); timeout 600 ./run.sh reward_module.so c $A $D/mut/w.so n; echo "seed $s $m | $(python3 -I sum.py diff-c.jsonl 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*') $(tail -1 logs/run-c.txt)"; done; rm -f diff-c.jsonl mut/w.so; echo DONE
