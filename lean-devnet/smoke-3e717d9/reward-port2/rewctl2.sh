#!/bin/bash
# rewctl2.sh: Reward again with the mint-extension cases, and the two jumps that the first control run missed
. $(dirname $0)/env.sh; cd $D; A=$F/frozen-3e717d9/reward_module.so N=$F/frozen-29e5faf/reward_module.so; export H_EXPECT=0 H_CAP=8 H_CAPERR=4 H_RAND=300; h() { python3 -I sum.py $1 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*'; }
./run.sh reward_module.so rew-m $A $N n; echo "old against new, with mint extensions | $(h diff-rew-m.jsonl) $(tail -1 logs/run-rew-m.txt)"
for s in 5 38; do m=$(python3 -I mut.py $N mut/w.so $s); ./run.sh reward_module.so c $A $D/mut/w.so n; echo "seed $s $m | $(h diff-c.jsonl)"; done; rm -f diff-c.jsonl mut/w.so; echo DONE
