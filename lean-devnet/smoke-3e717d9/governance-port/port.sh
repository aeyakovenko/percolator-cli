#!/bin/bash
# port.sh: the Governance DSL port dbdabd26 against 3e717d9: plain comparison, everything must be identical. Then controls.
. $(dirname $0)/env.sh; cd $D; N=$F/frozen-dbdabd2/governance_module.so; export H_EXPECT=0 H_ORDER=2 H_CAP=20 H_CAPERR=8 H_RAND=3000
./run.sh governance_module.so port-n $GN $N n; ./run.sh governance_module.so port-p $GN $N p; echo RUNS DONE
export H_ORDER=1 H_CAP=6 H_CAPERR=4 H_RAND=300 H_MATRIX=1
for x in "$GN n" "$N p"; do set -- $x; ./run.sh governance_module.so c $1 $1 $2; echo "same file on both sides | $(python3 -I sum.py diff-c.jsonl | head -1)"; done
for s in $(seq 1 60); do m=$(python3 -I mut.py $N mut/r.so $s); timeout 200 ./run.sh governance_module.so c $GN $D/mut/r.so n; echo "seed $s $m | $(python3 -I sum.py diff-c.jsonl 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*') $(tail -1 logs/run-c.txt)"; done; rm -f diff-c.jsonl mut/r.so; echo DONE
