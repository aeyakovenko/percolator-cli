#!/bin/bash
# c873.sh: controls for p873.sh: the same file twice, then one instruction broken per copy, only inside the changed blocks: every conditional jump, and up to 40 per file with other instructions
. $(dirname $0)/env.sh; cd $D; N=$F/frozen-873ca01; export H_EXPECT=0 H_CONTROL=1 H_CAP=3 H_CAPERR=1 H_RAND=100 H_MATRIX=1 H_ORDER=1 H_FOCUS=11 H_BOOKS=500
one() { ./run.sh $1.so 873c $2 $3 w; python3 -I sum.py diff-873c.jsonl 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*'; }
for a in "limit_matcher 3e717d9 390 468 30" "reward_module 29e5faf 2827 2839 40" "governance_module dbdabd2 277 289 40" "percolator 9d41c2f 11209 11432 0"; do set -- $a; O=$F/frozen-$2/$1.so
  echo "$1 old against old | $(one $1 $O $O)"; echo "$1 new against new | $(one $1 $N/$1.so $N/$1.so)"
  L=$(python3 -I fault.py $N/$1.so list $3 $4 | tr ' ' '\n'); I=$( (echo "$L" | grep j; echo "$L" | grep -v j | shuf --random-source=<(yes) -n $5) | sed 's/^.//' )
  for i in $I; do m=$(python3 -I fault.py $N/$1.so mut/f.so $i); echo "$1 $m | $(one $1 $O $D/mut/f.so) $(tail -1 logs/run-873c.txt)"; done; done; rm -f mut/f.so diff-873c.jsonl; echo DONE
